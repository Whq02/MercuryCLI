import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { goProofEnvironment, lspToolchain } from '../lib/lspToolchain.ts'
import { endProcessGroup, spawnInOwnGroup } from '../lib/processGroup.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { selectPythonInterpreterAsync } from '../../src/integrations/ide/pythonProject.ts'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { toPosixSeparators } from '../../src/platform/host-os/paths.ts'

const root = resolve(import.meta.dir, '../..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const dist = resolve(arg('--dist') ?? join(root, 'dist/mercury.mjs'))
const node = Bun.which('node')!
const out = arg('--out')
if (out) mkdirSync(out, { recursive: true })
if (!existsSync(dist)) throw new Error(`Build the product first: ${dist}`)
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'local-runner-lsp-')))
const model = 'qwen3.5:9b'
const names = ['LspRead', 'LspRename', 'LspMoveSymbol', 'LspMoveFile', 'LspCodeAction', 'LspFormat', 'LspRequest']
type Frame = Record<string, any>
type Request = { model: string; tools?: Array<{ function: { name: string } }>; messages: Frame[] }
type Call = { name: string; input: Record<string, unknown> }
let calls: Array<Call | ((last: string) => Call)> = []
let requests: Request[] = []
let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', chunk => { raw += String(chunk) })
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: model, owned_by: 'vllm', max_model_len: 262144 }] }))
      return
    }
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') {
      res.writeHead(404)
      res.end('{}')
      return
    }
    const body = JSON.parse(raw) as Request
    requests.push(body)
    const step = calls[requests.length - 1]
    const tool = body.messages.filter(message => message.role === 'tool').at(-1)
    const call = typeof step === 'function' ? step(typeof tool?.content === 'string' ? tool.content : JSON.stringify(tool?.content ?? '')) : step
    const sse = (delta: unknown, finish: string | null = null): string => `data: ${JSON.stringify({
      model: body.model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 100, completion_tokens: 10 } } : {}),
    })}\n\n`
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ role: 'assistant' }) + sse(call
      ? { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }] }
      : { content: 'LOCAL-LSP-DONE' }) + sse({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
  })
})
await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
try {
  const toolchain = lspToolchain(scratch, dirname(node) + delimiter + (process.env.PATH ?? ''))
  const { available } = toolchain
  for (const mode of ['on', 'rows', 'off', 'lean']) {
    const home = join(scratch, mode, 'home')
    const cwd = join(scratch, mode, 'project')
    mkdirSync(cwd, { recursive: true })
    seedFirstRun(home, [cwd])
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'local-lsp-fixture', private: true }))
    writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['*.ts'] }))
    writeFileSync(join(cwd, 'lib.ts'), 'export const budget = 42\n')
    writeFileSync(join(cwd, 'main.ts'), 'import { budget } from "./lib"\nexport const total = budget\n')
    symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
    const enabled = mode === 'on' || mode === 'rows'
    calls = enabled ? [
      { name: 'ToolSearch', input: { query: 'select:LspRead' } },
      { name: 'LspRead', input: { operation: 'serverStatus', filePath: join(cwd, 'main.ts') } },
      { name: 'LspRead', input: { operation: 'goToDefinition', filePath: join(cwd, 'main.ts'), line: 2, character: 22 } },
      { name: 'LspRead', input: { operation: 'serverStatus', filePath: join(cwd, 'main.ts') } },
    ] : []
    const rust = mode === 'on' && toolchain.rust && available('rust-analyzer', ['--version'])
    const lib = join(cwd, 'src/lib.rs')
    const child = join(cwd, 'src/math.rs')
    const negative = join(cwd, 'src/edits/mod.rs')
    const protectedItems = 'pub fn plain() {}\n#[inline]\n// keep this with its attribute\npub fn marked() {}\n'
    const consumer = 'pub fn call() -> i32 { sample::test(2) }\n'
    if (rust) {
      console.log(`[INFO] Rust: ${toolchain.rust}`)
      mkdirSync(dirname(negative), { recursive: true })
      writeFileSync(negative, protectedItems)
      writeFileSync(join(cwd, 'rust-analyzer.toml'), 'cachePriming.enable = false\nfiles.excludeDirs = ["node_modules"]\n')
      writeFileSync(join(cwd, 'Cargo.toml'), '[package]\nname="sample"\nversion="0.1.0"\nedition="2021"\n[lib]\npath="src/lib.rs"\n')
      writeFileSync(join(cwd, 'rust-project.json'), JSON.stringify({ crates: [
        { display_name: 'sample', root_module: 'src/lib.rs', edition: '2021', deps: [], cfg: [] },
        { display_name: 'edits', root_module: 'src/edits/mod.rs', edition: '2021', deps: [], cfg: [] },
        { display_name: 'consumer', root_module: 'src/consumer.rs', edition: '2021', deps: [{ crate: 0, name: 'sample' }], cfg: [] },
      ] }))
      writeFileSync(join(cwd, 'src/consumer.rs'), consumer)
      writeFileSync(lib, 'pub fn plus(x: i32) -> i32 { x + 1 }\npub fn test(a: i32) -> i32 {\n    let n = a + 3;\n    plus(n)\n}\n')
      calls.push(
        { name: 'ToolSearch', input: { query: 'select:LspCodeAction,LspMoveSymbol,LspRename' } },
        { name: 'Read', input: { file_path: lib } },
        { name: 'LspCodeAction', input: { filePath: lib, line: 3, character: 13, endCharacter: 18, refactor: 'extractFunction', newName: 'offset', apply: true } },
        { name: 'LspCodeAction', input: { filePath: lib, line: 4, character: 6, refactor: 'inline' } },
        { name: 'Read', input: { file_path: negative } },
        ...['match.rs', '_.rs', 'marked_item.rs'].map((file, i) => ({ name: 'LspMoveSymbol', input: { filePath: negative, line: i === 2 ? 4 : 1, character: 8, targetPath: join(dirname(negative), file), apply: true } })),
        { name: 'LspMoveSymbol', input: { filePath: lib, line: 1, character: 8, targetPath: child, apply: true } },
        { name: 'LspRename', input: { filePath: lib, line: 4, character: 8, newName: 'compute', apply: true } },
      )
    } else if (mode === 'on') noteProofSkip('prove-slow-local-runner-lsp', 'no usable rust-analyzer and Cargo toolchain in the scratch environment')
    const go = mode === 'rows' && Bun.which('gopls') && Bun.which('go')
    const mainGo = join(cwd, 'input_data.go')
    const helperGo = join(cwd, 'helper.go')
    const cacheRoot = join(scratch, mode, 'tmp')
    mkdirSync(cacheRoot)
    const clientGo = join(cwd, 'client/example.go')
    const testAt = (): { line: number; character: number } => {
      const lines = readFileSync(mainGo, 'utf8').split('\n')
      const line = lines.findIndex(text => text.startsWith('func Test('))
      return { line: line + 1, character: 6 }
    }
    if (go) {
      writeFileSync(join(cwd, 'go.mod'), 'module example.com/sample\n\ngo 1.22\n')
      mkdirSync(join(cwd, 'client'))
      writeFileSync(clientGo, 'package client\n\nimport "example.com/sample"\n\nvar Result = sample.Plus(1, 2)\n')
      writeFileSync(mainGo, 'package sample\n\nfunc Plus(x int, unused int) int { return x + 1 }\n\nfunc Test(a int) int {\n\tn := a + 3\n\treturn Plus(n, 2)\n}\n')
      calls.push(
        { name: 'ToolSearch', input: { query: 'select:LspCodeAction,LspMoveSymbol,LspRename' } },
        { name: 'Read', input: { file_path: mainGo } },
        { name: 'Read', input: { file_path: clientGo } },
        { name: 'LspCodeAction', input: { filePath: mainGo, line: 6, character: 7, endCharacter: 12, refactor: 'extractVariable', newName: 'amount' } },
        { name: 'LspCodeAction', input: { filePath: mainGo, line: 7, character: 10, refactor: 'inline' } },
        { name: 'LspCodeAction', input: { filePath: mainGo, line: 3, character: 20, refactor: 'removeParameter', apply: true } },
        { name: 'LspRename', input: { filePath: mainGo, line: 3, character: 7, newName: 'Add', apply: true } },
        { name: 'LspMoveSymbol', input: { filePath: mainGo, line: 3, character: 7, targetPath: join(cwd, 'target_windows.gen.go'), apply: true } },
        { name: 'LspMoveSymbol', input: { filePath: mainGo, line: 3, character: 7, targetPath: helperGo, apply: true } },
        () => ({ name: 'LspCodeAction', input: { filePath: mainGo, ...testAt(), kind: 'refactor.extract.toNewFile' } }),
        last => ({ name: 'LspCodeAction', input: { filePath: mainGo, ...testAt(), kind: 'refactor.extract.toNewFile', actionId: /id:(ca-[0-9a-f]+)/.exec(last)?.[1] ?? 'no-listed-action' } }),
      )
    } else if (mode === 'rows') noteProofSkip('prove-slow-local-runner-lsp', 'gopls or Go is not installed')
    const cpp = mode === 'on' && available('clangd', ['--version'])
    const sourceCpp = join(cwd, 'sample.cpp')
    const header = join(cwd, 'sample.h')
    const cppStart = calls.length
    if (cpp) {
      writeFileSync(header, 'int plus(int x);\n')
      writeFileSync(sourceCpp, '#include "sample.h"\nint plus(int x) { return x + 1; }\nint test(int a) {\n    int n = a + 3;\n    return plus(n);\n}\n')
      writeFileSync(join(cwd, 'compile_commands.json'), JSON.stringify([{ directory: cwd, command: 'clang++ -std=c++17 -c sample.cpp', file: 'sample.cpp' }]))
      calls.push(
        { name: 'ToolSearch', input: { query: 'select:LspCodeAction,LspMoveSymbol,LspRename' } },
        { name: 'Read', input: { file_path: sourceCpp } },
        { name: 'Read', input: { file_path: header } },
        { name: 'LspCodeAction', input: { filePath: sourceCpp, line: 4, character: 13, endCharacter: 18, refactor: 'extractVariable', newName: 'amount', apply: true } },
        { name: 'LspCodeAction', input: { filePath: sourceCpp, line: 2, character: 6, refactor: 'inline', apply: true } },
        { name: 'LspRename', input: { filePath: sourceCpp, line: 2, character: 6, newName: 'sum' } },
        { name: 'LspMoveSymbol', input: { filePath: sourceCpp, line: 2, character: 6, targetPath: header, apply: true } },
      )
    } else if (mode === 'on') noteProofSkip('prove-slow-local-runner-lsp', 'clangd is not installed')
    const env: NodeJS.ProcessEnv = {
      ...goProofEnvironment(home, join(scratch, 'go-caches'), go ? cacheRoot : tmpdir()), ...toolchain.env,
      TERM: 'dumb', NO_COLOR: '1', MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_LOCAL_PROBE_TARGETS: `vllm=${base}`,
      MERCURY_BOOT_PREFLIGHT: '0', ...(mode === 'off' ? { MERCURY_LSP: '0' } : {}),
    }
    const pythonStart = calls.length
    const py = join(cwd, 'pkg/lib.py')
    const caller = join(cwd, 'consumer/example.py')
    const moved = join(cwd, 'pkg/helpers.py')
    const report = join(cwd, 'report.py')
    const conflict = join(cwd, 'pkg/occupied.py')
    const single = join(cwd, 'single.py')
    const python = mode === 'rows' && (existsSync(join(dirname(dist), 'vendor', 'pyright')) || Bun.which('pyright-langserver'))
    const chosen = python ? await withFrozenEnv({ ...env, MERCURY_PYTHON_VENDOR_DIR: join(dirname(dist), 'vendor', 'python') }, () => selectPythonInterpreterAsync(cwd)) : undefined
    const rope = python && (existsSync(join(dirname(dist), 'vendor/rope/wheels.json')) || (chosen?.state === 'ok' && available(chosen.command, ['-I', '-B', '-c', 'import rope.refactor.move'])))
    if (python) {
      mkdirSync(dirname(py))
      mkdirSync(dirname(caller))
      writeFileSync(join(dirname(py), '__init__.py'), '')
      writeFileSync(join(dirname(caller), '__init__.py'), '')
      writeFileSync(py, 'def plus(x, unused):\n    return x + 1\n\ndef total(a):\n    n = a + 3\n    return plus(n, 2)\n')
      writeFileSync(caller, 'from pkg.lib import plus\nvalue = plus(1, 2)\n')
      writeFileSync(single, 'def twice(x):\n    return x * 2\n\ndef caller(x): return twice(x)\ndef another(y): return twice(y)\n')
      writeFileSync(conflict, 'def plus(x): return x - 1\n')
      writeFileSync(report, 'def square(x):\n    return x * x\n\nresult = square(2)\n')
      const action = (refactor: string, line: number, character: number, rest: Call['input'] = {}): Call => ({ name: 'LspCodeAction', input: { filePath: py, refactor, line, character, ...rest } })
      calls.push(
        { name: 'ToolSearch', input: { query: 'select:LspCodeAction,LspMoveSymbol,LspRename' } },
        { name: 'Read', input: { file_path: py } },
        { name: 'Read', input: { file_path: caller } },
        { name: 'LspRename', input: { filePath: py, line: 1, character: 5, newName: 'compute' } },
        action('extractVariable', 5, 9, { endCharacter: 14, newName: 'amount' }),
      )
      if (rope) calls.push(
        action('inline', 6, 13),
        action('addParameter', 1, 5, { newName: 'scale', value: '3' }),
        action('moveParameterLeft', 1, 13),
        action('removeParameter', 1, 13, { apply: true }),
        { name: 'LspMoveSymbol', input: { filePath: py, line: 1, character: 5, targetPath: moved, apply: true } },
        { name: 'Read', input: { file_path: report } },
        action('addParameter', 1, 5, { filePath: report, newName: 'factor', value: 'missing_factor', apply: true }),
        { name: 'LspMoveSymbol', input: { filePath: moved, line: 1, character: 5, targetPath: conflict, apply: true } },
        { name: 'Read', input: { file_path: single } },
        action('addParameter', 1, 5, { filePath: single, newName: 'x', value: '0', apply: true }),
        action('inline', 4, 23, { filePath: single, apply: true }),
      )
    }
    const originalPaths = new Set(readdirSync(cwd))
    requests = []
    const prompt = 'Load LspRead, inspect the server status, find the definition of budget on line 2 of main.ts, and inspect the server status again.'
    const started = performance.now()
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
      const child = spawnInOwnGroup(node, [dist, 'run', ...(mode === 'rows' ? ['--input=rows'] : [prompt]), '--model', `local/${model}`, '--ephemeral', '--mode', 'implement', '--format', 'rows', ...(mode === 'lean' ? ['--lean'] : [])], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      let stdout = ''; let stderr = ''
      const timer = setTimeout(() => endProcessGroup(child), 90_000)
      child.stdout!.on('data', chunk => { stdout += String(chunk) })
      child.stderr!.on('data', chunk => { stderr += String(chunk) })
      child.on('error', error => { clearTimeout(timer); endProcessGroup(child); reject(error) })
      child.on('close', code => { clearTimeout(timer); endProcessGroup(child); done({ code, stdout, stderr }) })
      child.stdin!.end(mode === 'rows' ? `${JSON.stringify({ type: 'prompt', content: prompt })}\n` : '')
    })
    if (out) {
      writeFileSync(join(out, `${mode}-rows.jsonl`), result.stdout)
      writeFileSync(join(out, `${mode}-stderr.txt`), result.stderr)
      writeFileSync(join(out, `${mode}-requests.json`), JSON.stringify(requests, null, 2))
    }
    const frames: Frame[] = result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
    const session = frames.find(frame => frame.type === 'session')
    const pool = session?.tools ?? []
    check(`${mode}: built headless run uses the local model`, session?.model === `local/${model}`, JSON.stringify(session?.model) + ' | the session frame of the built run must name local/' + model + '; check the --model handling of mercury run')
    check(`${mode}: run completes`, result.code === 0 && frames.some(frame => frame.type === 'outcome' && frame.status === 'completed' && frame.answer === 'LOCAL-LSP-DONE'), `${result.code}: ${result.stderr.slice(0, 500)}` + ' | the run must exit 0 with a completed outcome answering LOCAL-LSP-DONE; read the stderr above and the --out files')
    check(`${mode}: only the scripted local requests run`, requests.length === calls.length + 1 && requests.every(body => body.model === model), `requests=${requests.length}` + ' | expected ' + (calls.length + 1) + ' local requests, one per scripted call plus the final answer; a different count means the run asked the model more or fewer times than scripted')
    const first = requests[0]
    const schemas = first?.tools?.map(tool => tool.function.name) ?? []
    const firstText = JSON.stringify(first?.messages ?? [])
    if (!enabled) {
      check(`${mode}: explicit off or lean keeps LSP absent`, names.every(name => !pool.includes(name) && !schemas.includes(name) && !firstText.includes(`${name} — `)), 'with MERCURY_LSP=0 or --lean no Lsp tool may appear in the pool, the schemas or the first prompt; check the LSP gate in src/tools/lsp/lspTools.ts')
      continue
    }
    check(`${mode}: the complete LSP family is in the tool pool`, names.every(name => pool.includes(name)), pool.join(', ') + ' | all seven Lsp tools must be in the session tool pool when LSP is enabled; check src/tools/lsp/lspTools.ts')
    check(`${mode}: LspRead is announced but not eagerly sent as a schema`, !schemas.includes('LspRead') && firstText.includes('LspRead — ') && schemas.includes('ToolSearch'), schemas.join(', ') + ' | LspRead must be listed by name in the first prompt as a deferred tool, and only ToolSearch may carry a schema up front')
    const resultOf = (id: string): Frame | undefined => frames.find(frame => frame.type === 'tool_result' && frame.call_id === id)
    const admitted = resultOf('call_1')
    check(`${mode}: ToolSearch finds LspRead`, admitted?.status === 'ok' && admitted.output.includes('LspRead') && !admitted.output.includes('Nothing was loaded'), JSON.stringify(admitted) + ' | ToolSearch select:LspRead must load LspRead')
    const admittedText = requests[1]?.messages.find(message => message.role === 'tool' && message.tool_call_id === 'call_1')?.content ?? ''
    check(`${mode}: the local admission carries the definition in the result`, admittedText.includes('<tools>') && admittedText.includes('"name":"LspRead"') && admittedText.includes('goToDefinition'), admittedText.slice(0, 500) + ' | the ToolSearch result sent back to the model must carry the LspRead definition inside a tools block')
    check(`${mode}: admission never changes the tools prefix`, requests.every(body => JSON.stringify(body.tools) === JSON.stringify(first?.tools)), 'a later request carried a different tools array than the first; loading a deferred tool must leave the request tools prefix unchanged')
    const before = resultOf('call_2')
    check(`${mode}: discovery leaves the TypeScript server stopped until use`, before?.status === 'ok' && /mercury-ts — stopped/.test(before.output) && !/ — (running|starting)/.test(before.output), JSON.stringify(before) + ' | serverStatus before any LSP use must show mercury-ts stopped, not running or starting')
    const definition = resultOf('call_3')
    check(`${mode}: LspRead resolves budget to lib.ts line 1`, definition?.status === 'ok' && definition.output === 'Defined in lib.ts:1:14\n    export const budget = 42', JSON.stringify(definition) + ' | goToDefinition on main.ts line 2 must return exactly the lib.ts:1:14 definition text')
    const onWire = requests[3]?.messages.find(message => message.role === 'tool' && message.tool_call_id === 'call_3')?.content ?? ''
    check(`${mode}: the actual definition result reaches the local model`, onWire === 'Defined in lib.ts:1:14\n    export const budget = 42', onWire + ' | the tool result sent to the local model must equal the definition text unchanged')
    const after = resultOf('call_4')
    check(`${mode}: the definition starts the ordinary TypeScript server`, after?.status === 'ok' && /mercury-ts — running/.test(after.output), JSON.stringify(after) + ' | after goToDefinition the second serverStatus must show mercury-ts running')
    if (rust) {
      const result = (n: number): string => resultOf(`call_${n}`)?.output ?? ''
      const text = readFileSync(lib, 'utf8')
      check('Rust: named extraction applies in one call with diagnostics', text.includes('fn offset(') && text.includes('offset(a)') && result(7).includes('Post-apply diagnostics'), result(7))
      check('Rust: inline selects a single call and only previews', result(8).includes('Preview only') && !text.includes('n + 1'), result(8))
      check('Rust: a rename across crates returns a plan for the unread caller', /consumer\.rs — 1 edit\s+:1:\d+-1:\d+\s+test → compute/.test(result(14)) && /plan: lsp-/.test(result(14)) && text.includes('fn test(') && readFileSync(join(cwd, 'src/consumer.rs'), 'utf8') === consumer, result(14))
      check('Rust: no keyword or wildcard module, and attributes and comments move with their item', result(10).includes('keyword') && result(11).includes('does not exist') && !existsSync(join(dirname(negative), 'match.rs')) && !existsSync(join(dirname(negative), '_.rs')) && readFileSync(negative, 'utf8') === 'pub use crate::marked_item::marked;\n\npub fn plain() {}\npub mod marked_item;\n' && readFileSync(join(dirname(negative), 'marked_item.rs'), 'utf8') === protectedItems.slice('pub fn plain() {}\n'.length), [10, 11, 12].map(result).join(' | '))
      check('Rust: a child move creates the file and imports it for its caller', existsSync(child) && readFileSync(child, 'utf8').includes('pub fn plus(') && text.includes('pub mod math;') && text.includes('use crate::math::plus;') && text.includes('plus(n)') && result(13).includes('math.rs'), result(13))
    }
    if (go) {
      const result = (n: number): string => resultOf(`call_${n}`)?.output ?? ''
      check('Go: select extraction without listing', result(8).includes('amount := a + 3') && result(8).includes('Preview only'), result(8))
      check('Go: inline uses the server call expansion', result(9).includes('n + 1'), result(9))
      check('Go: change signature and rename in another package', readFileSync(clientGo, 'utf8').includes('sample.Add(1)') && result(10).includes('Post-apply diagnostics') && result(11).includes('client/example.go'), `${result(10)} | ${result(11)}`)
      check('Go: platform suffix before the first dot cannot change the build', result(12).includes('suffix') && !existsSync(join(cwd, 'target_windows.gen.go')) && readFileSync(mainGo, 'utf8').includes('func Test('), result(12))
      const unexpected = readdirSync(cwd).filter(path => !originalPaths.has(path) && join(cwd, path) !== helperGo)
      check('Go: no generated files outside the edit and no private index left behind', !unexpected.length && !readdirSync(cacheRoot).some(path => path.startsWith('gopls-index-')) && readFileSync(join(cwd, 'go.mod'), 'utf8') === 'module example.com/sample\n\ngo 1.22\n', unexpected.join(', '))
      check('Go: move to a named file in package', existsSync(helperGo) && readFileSync(helperGo, 'utf8').includes('func Add(x int)') && !readFileSync(mainGo, 'utf8').includes('func Add'), result(13))
      check('Go: the file extraction command action is listed with an id', /id:ca-[0-9a-f]+ .*\(refactor\.extract\.toNewFile\)/.test(result(14)), result(14))
      if (process.platform === 'win32') check('Go: the command action selected by id still refuses without the read-only sandbox and writes nothing', result(15).includes('write confinement unavailable') && !unexpected.length && readFileSync(mainGo, 'utf8').includes('func Test('), result(15))
      else check('Go: the selected command runs confined but cannot create a file outside a move', result(15).includes("resource operation 'create' not supported") && !unexpected.length && readFileSync(mainGo, 'utf8').includes('func Test('), result(15))
    }
    if (cpp) {
      const result = (n: number): string => resultOf(`call_${cppStart + n}`)?.output ?? ''
      const text = readFileSync(sourceCpp, 'utf8')
      check('C++: inline call is not a move', result(5).includes('clangd') && result(5).includes('Nothing was written'), result(5))
      check('C++: rename covers declaration and definition', result(6).includes('sample.cpp') && result(6).includes('sample.h'), result(6))
      if (result(4).includes('write confinement unavailable')) {
        check('C++: no command edits without confinement', text.includes('return x + 1;') && !text.includes('amount') && result(7).includes('write confinement unavailable'), result(7))
        noteProofSkip('prove-slow-local-runner-lsp', 'clangd tweaks need the read-only command sandbox')
      } else {
        check('C++: extract into a named variable', text.includes('amount = a + 3') && text.includes('n = amount') && result(4).includes('Post-apply diagnostics'), result(4))
        check('C++: move the body to its declaration', readFileSync(header, 'utf8').includes('return x + 1;') && !text.includes('return x + 1;'), result(7))
      }
    }
    if (python) {
      const result = (n: number): string => resultOf(`call_${pythonStart + n}`)?.output ?? ''
      check('Python: Pyright rename reaches another package', result(4).includes('consumer/example.py') && result(4).includes('compute'), result(4))
      if (rope) {
        check('Python: named extraction previews without writing', result(5).includes('amount = a + 3') && result(5).includes('Preview only'), result(5))
        check('Python: inline selects the call', result(6).includes('Preview only') && result(6).includes('n + 1'), result(6))
        check('Python: add and reorder update calls', result(7).includes('scale') && result(7).includes('plus(1, 2, 3)') && result(8).includes('plus(2, 1)'), `${result(7)} | ${result(8)}`)
        const client = readFileSync(caller, 'utf8')
        check('Python: remove a parameter and move across modules', result(9).includes('consumer/example.py') && result(10).includes('Post-apply diagnostics: 0 error(s)') && !result(10).includes('Not fully checked') && existsSync(moved) && readFileSync(moved, 'utf8').includes('def plus(x)') && client.includes('helpers') && client.includes('plus(1)') && !readFileSync(py, 'utf8').includes('def plus('), `${result(9)} | ${result(10)}`)
        const inlined = readFileSync(single, 'utf8')
        check('Python: duplicate argument is refused', /duplicate|already (?:defined|exists)/i.test(result(15)) && result(15).includes('Nothing was written'), result(15))
        check('Python: inline a call on a def line, not its other callers', inlined.includes('def twice(x):') && inlined.includes('def caller(x): return x * 2') && inlined.includes('def another(y): return twice(y)'), `${result(16)} | ${inlined}`)
        check('Python: a destination binding cannot be overwritten', result(13).includes('already defines plus') && readFileSync(conflict, 'utf8') === 'def plus(x): return x - 1\n', result(13))
        check('Python: an error after apply leads with undo and a location', result(12).split('\n')[0]?.includes('/rewind') === true && result(12).includes('report.py:') && result(12).includes('missing_factor'), result(12))
      } else {
        const named = /(\S+) -m pip install rope==/.exec(result(5))?.[1]
        const ran = chosen?.state === 'ok' ? chosen : undefined
        check('Python: unavailable Rope names the Python Mercury ran, gives an install command that runs here, and writes nothing', !readFileSync(py, 'utf8').includes('amount') && !!ran && (ran.envKind === 'bundled' ? named === undefined && result(5).includes('the Python Mercury ships') : named === toPosixSeparators(ran.command) && available(named, ['-c', ''])), `${result(5)} | Mercury chose ${JSON.stringify(chosen)}; the refusal must name that Python, and its install command must run here (src/integrations/lsp/ropeLane.ts)`)
        noteProofSkip('prove-slow-local-runner-lsp', 'Rope is not installed or packed')
      }
    } else if (mode === 'rows') noteProofSkip('prove-slow-local-runner-lsp', 'Pyright is not installed or packed')
    console.log(`[INFO] ${mode}: ${Math.round(performance.now() - started)} ms`)
  }
} finally {
  server.closeAllConnections()
  await new Promise<void>(done => server.close(() => done()))
  removeScratch(scratch)
}
console.log(`prove-slow-local-runner-lsp: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
