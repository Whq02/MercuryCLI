import assert from 'node:assert/strict'
import ts from 'typescript'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { python3Candidates } from '../lib/python3.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BUN, PYTHON, SDK_PYTHON_FLOOR } from './runtime.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'

const root = resolve(import.meta.dir, '../..')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-packed-')))
const ANSWER = 'The packed package answered.'
const guard = setTimeout(() => { console.error('FAIL the packed-package proof timed out'); process.exit(1) }, 540000)
const win = process.platform === 'win32'
const tsc = join(root, 'node_modules/typescript/bin/tsc')
const builtCli = join(root, 'dist/mercury.mjs')
const UNION_MEMBERS_PROBE = String.raw`import importlib, json, re, typing
import mercury_cli_sdk as sdk
generated = importlib.import_module('mercury_cli_sdk.generated')
def text(annotation):
    if isinstance(annotation, str): return annotation
    if isinstance(annotation, typing.ForwardRef): return annotation.__forward_arg__
    return str(annotation).replace('typing.', '').replace('typing_extensions.', '')
out = {}
for name in sdk.__all__:
    obj = getattr(generated, name, None)
    if not (isinstance(obj, type) and issubclass(obj, dict) and hasattr(obj, '__annotations__')): continue
    constants = {}
    for key, annotation in obj.__annotations__.items():
        words = text(annotation)
        if words.startswith('NotRequired['): continue
        values = [part.strip().strip('"\'') for inner in re.findall(r'Literal\[([^\]]*)\]', words) for part in inner.split(',')]
        if values and re.fullmatch(r'(Literal\[[^\]]*\]\s*\|?\s*)+', words): constants[key] = sorted(values)
    out[name] = {'fields': sorted(obj.__annotations__), 'constants': constants}
print(json.dumps(out))
`

function command(cmd: string, args: string[], cwd = scratch, env: NodeJS.ProcessEnv = process.env): string {
  const result = spawnSync(cmd, args, { cwd, env: { ...env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', timeout: 180000 })
  assert.equal(result.status, 0, `${cmd} ${args.join(' ')}\n${result.stdout}${result.stderr}`)
  return result.stdout
}
function execute(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise(done => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''; let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (s: string) => { stdout += s })
    child.stderr.setEncoding('utf8').on('data', (s: string) => { stderr += s })
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000)
    child.once('close', status => { clearTimeout(timer); done({ status, stdout, stderr }) })
  })
}
const filesBelow = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => statSync(join(dir, name)).isFile()).map(name => name.replaceAll('\\', '/')).sort()
const blocksOf = (readme: string, lang: string): string[] => [...readme.matchAll(new RegExp('```' + lang + '\\n([\\s\\S]*?)```', 'g'))].map(match => match[1]!)
const slugOf = (heading: string): string => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-')
const proseOf = (readme: string): string => readme.replace(/```[\s\S]*?```/g, '')
const errorRowsOf = (readme: string): string[] => [...(/\n## Errors\n([\s\S]*?)\n## /.exec(readme)?.[1] ?? '').matchAll(/^\| `(\w+)` \|/gm)].map(match => match[1]!)
type RunOption = { flag: string; help: string; field?: string }
const cell = (words: string): string => words.replace(/[\\|*_<`[]/g, mark => `\\${mark}`)
const tableOf = (readme: string, heading: string): string[] => (new RegExp(`\\n### ${heading}\\n([\\s\\S]*?)(?=\\n#|$)`).exec(proseOf(readme))?.[1] ?? '').split('\n').filter(line => line.startsWith('| `'))
const flagRows = (options: RunOption[]): string[] => options.filter(option => option.field !== undefined).map(option => `| \`${option.field}\` | \`${option.flag}\` | ${cell(option.help)} |`)
const namesOf = (rows: string[]): string[] => rows.map(row => /^\| `([^`]+)` \|/.exec(row)![1]!).sort()
const quickstartOf = (readme: string, lang: string): { file: string; code: string; run: string[] } => {
  const match = new RegExp('Save this as `([^`]+)`:\\n\\n```' + lang + '\\n([\\s\\S]*?)```[\\s\\S]*?```sh\\n([^\\n]+)\\n```').exec(readme)
  assert(match, `the README names the Quickstart's file and the line that runs it`)
  return { file: match[1]!, code: match[2]!, run: match[3]!.split(' ') }
}

async function standIn(turns: ScriptedTurn[] | ((cwd: string) => ScriptedTurn[]), signedIn = true) {
  const home = realpathSync(mkdtempSync(join(scratch, 'home-')))
  const cwd = join(home, 'project'); mkdirSync(cwd)
  const temp = join(home, 'temp'); mkdirSync(temp)
  seedFirstRun(home, [cwd])
  const api = await startFixtureApi(typeof turns === 'function' ? turns(cwd) : turns)
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH!, TMPDIR: temp, TEMP: temp, TMP: temp, BROWSER: '/usr/bin/true', MERCURY_BIN: builtCli, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_DAEMON_DIR: join(home, 'daemon'), ANTHROPIC_BASE_URL: api.url, PYTHONDONTWRITEBYTECODE: '1', ...(signedIn ? { ANTHROPIC_API_KEY: 'fixture-key-000' } : {}), ...(win ? { SystemRoot: process.env.SystemRoot!, SystemDrive: process.env.SystemDrive!, USERPROFILE: home } : {}) }
  return { home, cwd, temp, api, env, close: async () => { await api.close(); rmSync(home, { recursive: true, force: true }) } }
}
const answers = (count: number): ScriptedTurn[] => Array.from({ length: count }, () => ({ kind: 'text' as const, text: ANSWER }))
const turnsFor = (code: string) => (cwd: string): ScriptedTurn[] =>
  /MercuryOutcomeError/.test(code) ? [{ kind: 'tool_use', name: 'Write', input: { file_path: join(cwd, 'hello.txt'), content: 'Hello\n' } }, ...answers(1)]
  : /maxTime: '2s'|max_time='2s'/.test(code) ? Array.from({ length: 100 }, () => ({ kind: 'error' as const, status: 429, errorType: 'rate_limit_error', message: 'Fixture capacity reached.', headers: { 'retry-after': '0' } }))
  : /defineTool|define_tool/.test(code) ? [{ kind: 'tool_use', name: 'mcp__sdk-tools__greeting', input: {} }, ...answers(1)]
  : /AskUserQuestion/.test(code) ? [{ kind: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: 'Which database?', header: 'Database', options: [{ label: 'SQLite', description: 'One file' }, { label: 'Postgres', description: 'A server' }], multiSelect: false }] } }, ...answers(1)]
  : answers(8)

async function runBlocks(label: string, blocks: string[], launch: (index: number) => [string, string[]]): Promise<void> {
  const failures: string[] = []
  let next = 0
  const worker = async () => {
    while (next < blocks.length) {
      const index = next++
      const code = blocks[index]!
      const c = await standIn(turnsFor(code))
      try {
        const [cmd, args] = launch(index)
        const result = await execute(cmd, args, c.cwd, c.env)
        const out = `${result.stdout}${result.stderr}`
        assert.equal(result.status, 0, out)
        if (/answer/.test(code) && !/MercuryOutcomeError/.test(code) && !/fixtureOutcomeRow|fixture_outcome_row/.test(code)) assert(result.stdout.includes(ANSWER), out)
        if (/maxTime: '2s'|max_time='2s'/.test(code)) {
          assert.match(result.stdout, /^Retry \d+ in \d+(?:\.\d+)? ms$/m, 'the rate-limited example prints retry progress')
          assert.match(result.stdout, /^time_limit$/m, 'the time bound settles persistent 429 replies')
          assert(c.api.messageRequests().length > 0, 'the example reached the scripted rate-limited model')
        }
        if (/MercuryOutcomeError/.test(code)) {
          assert.match(out, /^blocked /m, 'the helper retains the non-completed outcome')
          assert.match(out, /Write/, 'the error names the blocked tool')
          assert.match(out, /--allowed-tools Write/, 'the error retains the grant guidance')
          assert.match(out, /host that answers asks/, 'the error retains the host guidance')
          assert(!existsSync(join(c.cwd, 'hello.txt')), 'the example did not grant itself write permission')
          assert(c.api.requests.some(request => request.raw.includes('tool_result') && request.raw.includes('auto-denied')), 'the example exercised a real unanswered permission ask')
        }
        if (/defineTool|define_tool/.test(code)) assert(c.api.requests.some(request => request.raw.includes('Hello') && request.raw.includes('tool_result')), 'the inline tool was never called by the example agent')
        if (/AskUserQuestion/.test(code)) assert(c.api.requests.some(request => request.raw.includes('tool_result') && request.raw.includes('User has answered your questions')), 'the host answered the question the model asked, and the model read the answer')
        assert.deepEqual(readdirSync(c.temp), [], `block ${index + 1} left files in its temporary folder`)
      } catch (error) { failures.push(`${label} block ${index + 1}\n${error}`) } finally { await c.close() }
    }
  }
  await Promise.all([worker(), worker(), worker()])
  assert.deepEqual(failures, [])
}

try {
  const excluded = (p: string) => /[\\/](dist|node_modules|__pycache__)([\\/]|$)/.test(p)
  for (const dir of ['sdk', 'sdk-py']) cpSync(join(root, dir), join(scratch, dir), { recursive: true, filter: p => !excluded(p) })
  const pkg = JSON.parse(readFileSync(join(scratch, 'sdk/package.json'), 'utf8')) as { name: string; version: string; files: string[]; scripts: { build: string }; repository: { url: string; directory: string } }
  const tsReadme = readFileSync(join(root, 'sdk/README.md'), 'utf8')
  const pyReadme = readFileSync(join(root, 'sdk-py/README.md'), 'utf8')

  for (const [name, readme] of [['sdk/README.md', tsReadme], ['sdk-py/README.md', pyReadme]] as const) {
    const prose = proseOf(readme)
    const targets = [...prose.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]!)
    assert.deepEqual(targets.filter(target => !target.startsWith('https://') && !target.startsWith('#')), [], `${name}: every link is an absolute https address or a heading of the page, so it answers on every package page`)
    const headings = [...prose.matchAll(/^#{2,3} (.+)$/gm)].map(match => slugOf(match[1]!))
    assert.deepEqual(targets.filter(target => target.startsWith('#') && !headings.includes(target.slice(1))), [], `${name}: every in-page link names a heading`)
    const contents = [...(/\n## Contents\n\n([\s\S]*?)\n\n## /.exec(prose)?.[1] ?? '').matchAll(/^- \[([^\]]+)\]\(#([^)]+)\)$/gm)].map(match => [match[1]!, match[2]!])
    const sections = [...prose.matchAll(/^## (.+)$/gm)].map(match => match[1]!).filter(heading => heading !== 'Contents')
    assert.deepEqual(contents, sections.map(heading => [heading, slugOf(heading)]), `${name}: the Contents list names every section, in order`)
    const named = new Set([...prose.matchAll(/`mercury ((?:[a-z][a-z-]*)(?: [a-z][a-z-]*)*)/g)].map(match => match[1]!))
    for (const words of named) command('node', [builtCli, 'help', ...words.split(' ')], scratch, { ...process.env, MERCURY_CONFIG_DIR: join(scratch, 'help-home') })
    assert(named.size > 0, `${name} names the mercury commands a caller runs`)
  }
  console.log('PASS both READMEs: every link is absolute or a heading, the Contents list is the sections in order, and every mercury command they name is one of the built CLI')

  symlinkSync(join(root, 'node_modules'), join(scratch, 'sdk/node_modules'), 'junction')
  command('node', [tsc, '-p', join(scratch, 'sdk/tsconfig.json')])
  command('node', pkg.scripts.build.split(' && ')[1]!.split(' ').slice(1), join(scratch, 'sdk'))
  rmSync(join(scratch, 'sdk/node_modules'))
  mkdirSync(join(scratch, 'packed'))
  command(BUN, ['pm', 'pack', '--destination', join(scratch, 'packed')], join(scratch, 'sdk'))
  assert.deepEqual(readdirSync(join(scratch, 'packed')), [`${pkg.name}-${pkg.version}.tgz`])
  command(PYTHON, ['-I', '-S', '-c', `import tarfile;tarfile.open(${JSON.stringify(join(scratch, 'packed', `${pkg.name}-${pkg.version}.tgz`))}).extractall(${JSON.stringify(join(scratch, 'unpacked'))},**({'filter':'data'} if hasattr(tarfile,'data_filter') else {}))`])
  const shipped = join(scratch, 'unpacked/package')
  const expected = ['package.json', ...pkg.files.flatMap(entry => statSync(join(scratch, 'sdk', entry)).isDirectory() ? filesBelow(join(scratch, 'sdk', entry)).map(name => `${entry}/${name}`) : [entry])].sort()
  assert.deepEqual(filesBelow(shipped), expected, 'the tarball holds package.json and what "files" names, nothing else')
  assert.equal(readFileSync(join(shipped, 'README.md'), 'utf8'), tsReadme)
  const entryOf = (changelog: string): string => /\n## ([^\n]+)\n([\s\S]*?)(?=\n## |$)/.exec(changelog)?.slice(1).join('\n') ?? ''
  const tsEntry = entryOf(readFileSync(join(shipped, 'CHANGELOG.md'), 'utf8'))
  assert.match(tsEntry, new RegExp(`^${pkg.version.replaceAll('.', '\\.')}\\n[\\s\\S]*^Built and tested with Mercury \\d+\\.\\d+\\.\\d+\\S*\\.$`, 'm'), 'the changelog in the tarball opens with the package version and names the Mercury it was built and tested with')
  assert(tsReadme.includes(`${pkg.repository.url.replace(/\.git$/, '')}/blob/main/${pkg.repository.directory}/CHANGELOG.md`), 'sdk/README.md links the changelog by its absolute address')
  console.log(`PASS the tarball holds package.json and what "files" names, ${expected.length} files; its changelog opens with ${pkg.version} and names the Mercury that release was built and tested with`)
  const declarations = ts.createProgram([join(shipped, 'dist/index.d.ts')], {})
  const checker = declarations.getTypeChecker()
  const undocumented: string[] = []
  let documented = 0
  const optionTypes = new Map<string, Array<{ name: string; words: string }>>()
  const wordsOf = (node: ts.Node): string => ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc).map(doc => ts.getTextOfJSDocComment(doc.comment) ?? '').join(' ')
  for (const exported of checker.getExportsOfModule(checker.getSymbolAtLocation(declarations.getSourceFile(join(shipped, 'dist/index.d.ts'))!)!)) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
    for (const declaration of symbol.declarations ?? []) {
      if (ts.isClassDeclaration(declaration)) {
        for (const member of declaration.members) {
          if ((member.name !== undefined && ts.isPrivateIdentifier(member.name)) || ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Private) continue
          if (wordsOf(member) !== '') documented++
          else undocumented.push(`${exported.name}.${member.name?.getText() ?? 'constructor'}`)
        }
      }
      const fields = ts.isInterfaceDeclaration(declaration) ? declaration.members : ts.isTypeAliasDeclaration(declaration) && ts.isTypeLiteralNode(declaration.type) ? declaration.type.members : undefined
      if (fields === undefined || !exported.name.endsWith('Options')) continue
      optionTypes.set(exported.name, fields.map(field => ({ name: field.name!.getText(), words: wordsOf(field) })))
    }
  }
  const optionFields = [...optionTypes].flatMap(([type, fields]) => fields.map(field => ({ ...field, type })))
  assert.deepEqual([...undocumented, ...optionFields.filter(field => field.words === '').map(field => `${field.type}.${field.name}`)], [], 'every public member of every class and every field of every options type the packed package exports carries a line an editor shows on hover')
  console.log(`PASS the ${documented} public members of the classes the packed package exports and the ${optionFields.length} fields of its ${optionTypes.size} options types each carry a line an editor shows on hover`)
  const consumer = (name: string, manifest: object): string => {
    const dir = join(scratch, name)
    mkdirSync(join(dir, 'node_modules'), { recursive: true })
    cpSync(shipped, join(dir, 'node_modules', pkg.name), { recursive: true })
    symlinkSync(join(root, 'node_modules/@types'), join(dir, 'node_modules/@types'), 'junction')
    symlinkSync(join(root, 'node_modules/undici-types'), join(dir, 'node_modules/undici-types'), 'junction')
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return dir
  }
  const esm = consumer('consumer-esm', { type: 'module' })
  const tsBlocks = blocksOf(tsReadme, 'ts')
  assert(tsBlocks.length >= 4)
  mkdirSync(join(esm, 'blocks'))
  tsBlocks.forEach((code, index) => writeFileSync(join(esm, 'blocks', `block-${index + 1}.ts`), code))
  const strict = { target: 'ES2022', strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, skipLibCheck: false }
  writeFileSync(join(esm, 'tsconfig.json'), JSON.stringify({ compilerOptions: { ...strict, module: 'NodeNext', moduleResolution: 'NodeNext', rootDir: 'blocks', outDir: 'build' }, include: ['blocks/*.ts'] }))
  command('node', [tsc, '-p', join(esm, 'tsconfig.json')], esm)
  writeFileSync(join(esm, 'tsconfig.bundler.json'), JSON.stringify({ compilerOptions: { ...strict, module: 'ESNext', moduleResolution: 'Bundler', noEmit: true }, include: ['blocks/*.ts'] }))
  command('node', [tsc, '-p', join(esm, 'tsconfig.bundler.json')], esm)
  console.log(`PASS the ${tsBlocks.length} ts blocks of sdk/README.md compile as printed against the packed package under NodeNext and Bundler, strict, skipLibCheck false`)

  const cjs = consumer('consumer-cjs', {})
  writeFileSync(join(cjs, 'consumer.cts'), `import sdk = require('${pkg.name}')
import testing = require('${pkg.name}/testing')
async function main(): Promise<void> {
  const fixture = await testing.startFixtureServer({ rows: [testing.fixtureSessionRow(), testing.fixtureOutcomeRow({ answer: 'required' })] })
  try { console.log(sdk.VERSION, (await sdk.run({ mercury: fixture.mercury, prompt: 'test' }).outcome).answer) } finally { await fixture.close() }
}
void main()
`)
  writeFileSync(join(cjs, 'tsconfig.json'), JSON.stringify({ compilerOptions: { ...strict, module: 'NodeNext', moduleResolution: 'NodeNext', outDir: 'build' }, files: ['consumer.cts'] }))
  command('node', [tsc, '-p', join(cjs, 'tsconfig.json')], cjs)
  assert.equal(command('node', [join(cjs, 'build/consumer.cjs')], cjs).trim(), `${pkg.version} required`)
  console.log('PASS a CommonJS file compiles against the packed package and require() loads it and its testing entry on this Node')

  const tsOptions = JSON.parse(command('node', ['--input-type=module', '-e', `import { RUN_OPTIONS } from '${pkg.name}'; console.log(JSON.stringify(RUN_OPTIONS))`], esm)) as RunOption[]
  const tsFlagFields = new Map(tsOptions.filter(option => option.field !== undefined).map(option => [option.field!, option]))
  const runFields = optionTypes.get('RunOptions')!
  assert.deepEqual(runFields.filter(field => tsFlagFields.has(field.name)).map(field => field.words), runFields.filter(field => tsFlagFields.has(field.name)).map(field => `${tsFlagFields.get(field.name)!.help} (${tsFlagFields.get(field.name)!.flag})`), 'a field of RunOptions that sets a flag shows that flag and its help line on hover')
  assert.deepEqual(tableOf(tsReadme, 'Options that set a flag'), flagRows(tsOptions), 'sdk/README.md lists every option that sets a flag as the packed package tells it: the field, the flag and the help line')
  const wordRows = (fields: Array<{ name: string; words: string }>): string[] => fields.map(field => `| \`${field.name}\` | ${cell(field.words)} |`).sort()
  assert.deepEqual(tableOf(tsReadme, 'Options of the package').sort(), wordRows(runFields.filter(field => !tsFlagFields.has(field.name))), 'sdk/README.md lists every field of RunOptions that is not a flag, in the words an editor shows')
  assert.deepEqual(tableOf(tsReadme, 'Options of a session').sort(), wordRows(optionTypes.get('ConnectOptions')!), 'sdk/README.md lists every option of connect alone, in the words an editor shows')
  console.log(`PASS sdk/README.md lists the ${tsFlagFields.size} options that set a flag with the flag and help line the packed package carries, and the ${runFields.length - tsFlagFields.size} options of the package and the ${optionTypes.get('ConnectOptions')!.length} of a session in the words an editor shows`)

  const errorProbe = join(esm, 'errors.mjs')
  writeFileSync(errorProbe, `import * as sdk from '${pkg.name}'
import { startFixtureServer, fixtureOutcomeRow } from '${pkg.name}/testing'
const node = process.execPath
const raised = []
const raise = async thunk => { try { await thunk() } catch (error) { raised.push(error.constructor.name) } }
const outcomeOf = options => sdk.run({ prompt: 'x', ...options }).outcome
await raise(() => outcomeOf({ mercury: 'mercury-cli-sdk-no-such-executable' }))
await raise(() => outcomeOf({ mercury: [node, '-e', "process.stderr.write('error: unknown option');process.exit(2)"] }))
await raise(() => outcomeOf({ mercury: [node, '-e', 'process.exit(3)'] }))
await raise(() => sdk.connect({ mercury: [node, '-e', 'setInterval(() => {}, 1e9)'], timeoutMs: 300 }))
await raise(async () => outcomeOf({ mercury: [node, '-e', ''], schema: { type: 'nope' } }))
await raise(async () => sdk.assertCompleted(fixtureOutcomeRow({ status: 'failed', error: { message: 'm', class: 'server' } })))
await raise(async () => sdk.assertCompleted(fixtureOutcomeRow({ status: 'refused', error: { message: 'm', class: 'option' } })))
await raise(() => outcomeOf({ mercury: [node, '-e', "console.log('{broken')"] }))
await raise(async () => outcomeOf({ mercury: [] }))
const fixture = await startFixtureServer({ methods: { initialize: [{ result: { protocol: 1, runner: { version: 'fixture', pid: 1 }, session_id: 's' } }] } })
try { const session = await sdk.connect({ mercury: fixture.mercury }); await session.close(); await raise(() => session.facts()) } finally { await fixture.close() }
const exported = Object.entries(sdk).filter(([, value]) => typeof value === 'function' && (value === sdk.MercuryError || value.prototype instanceof sdk.MercuryError)).map(([name]) => name)
console.log(JSON.stringify({ raised, exported }))
`)
  const tsErrors = JSON.parse(command('node', [errorProbe], esm)) as { raised: string[]; exported: string[] }
  assert.deepEqual([...new Set(tsErrors.raised)].sort(), [...tsErrors.exported].sort(), 'every error class the packed package exports is raised by driving it')
  assert.deepEqual(errorRowsOf(tsReadme).sort(), [...tsErrors.exported].sort(), 'the Errors table of sdk/README.md has one row for each error class the packed package exports')

  const quick = quickstartOf(tsReadme, 'ts')
  const fresh = consumer('consumer-fresh', { name: 'fresh', version: '1.0.0', type: 'commonjs' })
  writeFileSync(join(fresh, quick.file), quick.code)
  assert.equal(quick.run[0], 'node')
  {
    const c = await standIn(answers(2))
    try {
      const result = await execute('node', [join(fresh, quick.run[1]!)], c.cwd, c.env)
      assert.equal(result.status, 0, result.stdout + result.stderr)
      assert(result.stdout.includes(ANSWER), result.stdout + result.stderr)
    } finally { await c.close() }
    const out = await standIn(answers(2), false)
    try {
      const result = await execute('node', [join(fresh, quick.run[1]!)], out.cwd, out.env)
      assert.match(result.stdout + result.stderr, /^failed \S.{20,}$/m, 'with no provider signed in the Quickstart prints the status and the reason')
      assert.equal(out.api.messageRequests().length, 0)
    } finally { await out.close() }
  }
  console.log(`PASS the Quickstart of sdk/README.md, saved as ${quick.file} in a "type": "commonjs" project and run by its own line, answers; with no provider signed in it prints the status and the reason`)

  await runBlocks('sdk/README.md ts', tsBlocks, index => ['node', [join(esm, 'build', `block-${index + 1}.js`)]])
  console.log(`PASS the ${tsBlocks.length} ts blocks run as printed on Node from node_modules against the built CLI, and none leaves a file in its temporary folder`)

  command(PYTHON, ['-I', '-S', join(scratch, 'sdk-py/build_backend.py'), join(scratch, 'artifacts')])
  const wheel = readdirSync(join(scratch, 'artifacts')).find(name => name.endsWith('.whl'))!
  const sdist = readdirSync(join(scratch, 'artifacts')).find(name => name.endsWith('.tar.gz'))!
  const wheelFacts = JSON.parse(command(PYTHON, ['-I', '-S', '-c', `import json,sys,zipfile
z=zipfile.ZipFile(sys.argv[1])
meta=next(n for n in z.namelist() if n.endswith('.dist-info/METADATA'))
head,_,body=z.read(meta).decode('utf-8').partition('\\n\\n')
print(json.dumps({'stored':[i.filename for i in z.infolist() if i.compress_type!=zipfile.ZIP_DEFLATED],'head':head.split('\\n'),'body':body}))`, join(scratch, 'artifacts', wheel)])) as { stored: string[]; head: string[]; body: string }
  assert.deepEqual(wheelFacts.stored, [], 'every member of the wheel is deflated')
  assert.equal(wheelFacts.body, pyReadme)
  const projectUrls = wheelFacts.head.filter(line => line.startsWith('Project-URL: ')).map(line => line.slice('Project-URL: '.length).split(', '))
  assert(projectUrls.length > 0 && projectUrls.every(([, url]) => url!.startsWith('https://')), 'every project link in the wheel metadata is an absolute https address')
  assert(wheelFacts.head.includes(`Version: ${pkg.version}`), 'the wheel and the npm package carry one version')
  const pages = Object.fromEntries(projectUrls) as Record<string, string>
  const manifest = JSON.parse(readFileSync(join(shipped, 'package.json'), 'utf8')) as { homepage: string; bugs: { url: string }; repository: { url: string } }
  assert(pyReadme.includes(pages.Changelog!), 'sdk-py/README.md links the changelog by the address the wheel metadata names')
  assert.deepEqual([pages.Homepage, pages.Issues, pages.Repository], [manifest.homepage, manifest.bugs.url, manifest.repository.url.replace(/\.git$/, '')], 'the npm page and the PyPI page name the same homepage, issue tracker and repository')

  command(PYTHON, ['-I', '-S', '-c', `import tarfile;tarfile.open(${JSON.stringify(join(scratch, 'artifacts', sdist))}).extractall(${JSON.stringify(join(scratch, 'sdist'))},**({'filter':'data'} if hasattr(tarfile,'data_filter') else {}))`])
  const unpackedSdist = join(scratch, 'sdist', readdirSync(join(scratch, 'sdist'))[0]!)
  assert.equal(entryOf(readFileSync(join(unpackedSdist, 'CHANGELOG.md'), 'utf8')).split('\n')[0], pkg.version, 'the changelog in the sdist opens with the package version')
  assert.match(entryOf(readFileSync(join(unpackedSdist, 'CHANGELOG.md'), 'utf8')), /^Built and tested with Mercury \d+\.\d+\.\d+\S*\.$/m, 'the changelog in the sdist names the Mercury the release was built and tested with')
  command(PYTHON, ['-I', '-S', join(unpackedSdist, 'build_backend.py'), join(scratch, 'from-sdist')])
  const venvPython = (name: string, base = PYTHON): string => { command(base, ['-m', 'venv', '--without-pip', join(scratch, name)]); return join(scratch, name, win ? 'Scripts/python.exe' : 'bin/python') }
  const python = venvPython('venv')
  const purelib = command(python, ['-c', 'import sysconfig;print(sysconfig.get_paths()["purelib"])']).trim()
  command(python, ['-c', `import zipfile;zipfile.ZipFile(${JSON.stringify(join(scratch, 'from-sdist', wheel))}).extractall(${JSON.stringify(purelib)})`])
  const importedFrom = (interpreter: string): string => command(interpreter, ['-c', 'import mercury_cli_sdk as s,importlib.metadata as m;print(s.__version__,m.version("mercury-cli-sdk"),s.__file__)'], scratch).trim()
  assert.equal(importedFrom(python), `${pkg.version} ${pkg.version} ${join(purelib, 'mercury_cli_sdk', '__init__.py')}`)
  console.log('PASS the wheel is deflated and carries the README and absolute project links, the same homepage, issue tracker and repository as the npm manifest; the wheel built from the unpacked sdist, placed in a venv made without pip, imports from site-packages at the package version')

  const pipEnv = { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1', PIP_NO_INPUT: '1' }
  const withPip = python3Candidates(root).find(candidate => spawnSync(candidate, ['-c', `import sys\nif sys.version_info[:2] < tuple(int(n) for n in sys.argv[1].split('.')): sys.exit(1)\nimport pip._internal.commands.install`, SDK_PYTHON_FLOOR], { encoding: 'utf8', timeout: 60000, env: pipEnv }).status === 0)
  if (withPip !== undefined) {
    const target = venvPython('venv-pip', withPip)
    command(withPip, ['-m', 'pip', '--python', target, 'install', '--no-index', '--no-deps', '--no-build-isolation', join(scratch, 'artifacts', sdist)], scratch, pipEnv)
    assert(importedFrom(target).startsWith(`${pkg.version} ${pkg.version} `))
    console.log('PASS pip installs the sdist through the in-tree build backend with no index and no build isolation, and the installed package imports')
  } else noteProofSkip('sdk-packed', `pip install of the sdist: no interpreter at the SDK's ${SDK_PYTHON_FLOOR} floor here can import pip's install command (the build-backend road above stands)`)

  const pyBlocks = blocksOf(pyReadme, 'python')
  assert(pyBlocks.length >= 4)
  mkdirSync(join(scratch, 'py-blocks'))
  pyBlocks.forEach((code, index) => writeFileSync(join(scratch, 'py-blocks', `block_${index + 1}.py`), code))
  const pyright = [join(root, 'vendor/pyright/extracted/index.js'), join(root, 'vendor/pyright/index.js')].find(existsSync)
  assert(pyright, 'the vendored Python type checker must be installed')
  writeFileSync(join(scratch, 'pyrightconfig.json'), JSON.stringify({ extraPaths: [purelib], include: ['py-blocks'], pythonVersion: SDK_PYTHON_FLOOR, typeCheckingMode: 'strict' }))
  command('node', [pyright, '--project', join(scratch, 'pyrightconfig.json')])
  console.log(`PASS the ${pyBlocks.length} python blocks of sdk-py/README.md are clean under pyright strict as printed, against the installed package`)

  const pyErrorProbe = join(scratch, 'errors.py')
  writeFileSync(pyErrorProbe, `import asyncio, inspect, json, sys
import mercury_cli_sdk as sdk
from mercury_cli_sdk.testing import start_fixture_server, fixture_outcome_row

raised = []
async def raise_(thunk):
    try:
        value = thunk()
        if inspect.isawaitable(value): await value
    except sdk.MercuryError as error: raised.append(type(error).__name__)
async def outcome_of(**options):
    return await (await sdk.run('x', **options)).outcome
async def main():
    py = sys.executable
    await raise_(lambda: outcome_of(mercury='mercury-cli-sdk-no-such-executable'))
    await raise_(lambda: outcome_of(mercury=[py, '-c', 'import sys;sys.stderr.write("error: unknown option");sys.exit(2)']))
    await raise_(lambda: outcome_of(mercury=[py, '-c', 'raise SystemExit(3)']))
    await raise_(lambda: sdk.connect(mercury=[py, '-c', 'import time;time.sleep(60)'], timeout=0.3))
    await raise_(lambda: outcome_of(mercury=[py, '-c', ''], schema={'type': 'nope'}))
    await raise_(lambda: sdk.assert_completed(fixture_outcome_row(status='failed', error={'message': 'm', 'class': 'server'})))
    await raise_(lambda: sdk.assert_completed(fixture_outcome_row(status='refused', error={'message': 'm', 'class': 'option'})))
    await raise_(lambda: outcome_of(mercury=[py, '-c', 'print("{broken")']))
    await raise_(lambda: outcome_of(mercury=[]))
    async with await start_fixture_server({'methods': {'initialize': [{'result': {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}}]}}) as fixture:
        session = await sdk.connect(mercury=fixture.mercury)
        await session.close()
        await raise_(lambda: session.facts())
    exported = [name for name in dir(sdk) if inspect.isclass(getattr(sdk, name)) and issubclass(getattr(sdk, name), sdk.MercuryError)]
    print(json.dumps({'raised': raised, 'exported': exported}))
asyncio.run(main())
`)
  const pyErrors = JSON.parse(command(python, [pyErrorProbe])) as { raised: string[]; exported: string[] }
  assert.deepEqual([...new Set(pyErrors.raised)].sort(), [...pyErrors.exported].sort(), 'every error class the installed wheel exports is raised by driving it')
  assert.deepEqual(errorRowsOf(pyReadme).sort(), [...pyErrors.exported].sort(), 'the Errors table of sdk-py/README.md has one row for each error class the installed wheel exports')
  assert.deepEqual([...pyErrors.exported].sort(), [...tsErrors.exported].sort(), 'the two languages export the same error classes')
  console.log(`PASS the ${tsErrors.exported.length} error classes each package exports are each raised by driving the installed package, and each README's Errors table has exactly those rows`)

  const pyOptions = JSON.parse(command(python, ['-c', `import dataclasses, inspect, json
import mercury_cli_sdk as sdk
of_run = inspect.signature(sdk.run).parameters
print(json.dumps({'options': sdk.RUN_OPTIONS, 'fields': [field.name for field in dataclasses.fields(sdk.RunOptions)], 'session': [name for name in inspect.signature(sdk.connect).parameters if name not in of_run]}))`])) as { options: RunOption[]; fields: string[]; session: string[] }
  const pyFlagFields = new Set(pyOptions.options.flatMap(option => option.field ?? []))
  assert.deepEqual(tableOf(pyReadme, 'Options that set a flag'), flagRows(pyOptions.options), 'sdk-py/README.md lists every option that sets a flag as the installed package tells it: the field, the flag and the help line')
  assert.deepEqual(namesOf(tableOf(pyReadme, 'Options of the package')), pyOptions.fields.filter(name => !pyFlagFields.has(name)).sort(), 'sdk-py/README.md lists every field of RunOptions that is not a flag')
  assert.deepEqual(namesOf(tableOf(pyReadme, 'Options of a session')), [...pyOptions.session].sort(), 'sdk-py/README.md lists every keyword connect names that run does not')
  console.log(`PASS sdk-py/README.md lists the ${pyFlagFields.size} options that set a flag with the flag and help line the installed package carries, and names the ${pyOptions.fields.length - pyFlagFields.size} options of the package and the ${pyOptions.session.length} of a session`)

  const published = JSON.parse(readFileSync(join(root, 'scripts/sdk/python-names-0.2.0.json'), 'utf8')) as { version: string; union_members: Array<{ name: string; required: string[]; constants: Record<string, string[]> }> }
  const members = JSON.parse(command(python, ['-c', UNION_MEMBERS_PROBE])) as Record<string, { fields: string[]; constants: Record<string, string[]> }>
  const renamed = [...(/\n### Renamed union members\n([\s\S]*?)\n## /.exec(readFileSync(join(unpackedSdist, 'CHANGELOG.md'), 'utf8'))?.[1] ?? '').matchAll(/^\| `(\w+)` \| (?:`(\w+)`|removed[^|]*) \|$/gm)].map(match => ({ was: match[1]!, is: match[2] }))
  assert.deepEqual(renamed.map(row => row.was), published.union_members.map(member => member.name), `the changelog's table has one row for each numbered union member name the published ${published.version} wheel exports`)
  for (const row of renamed) {
    const member = published.union_members.find(candidate => candidate.name === row.was)!
    if (row.is === undefined) {
      const union = row.was.slice(0, row.was.lastIndexOf('Choice'))
      assert(Object.keys(member.constants).length > 0 && !Object.entries(members).some(([name, shape]) => name.startsWith(union) && isDeepStrictEqual(shape.constants, member.constants)), `${row.was} is told as removed, and no member of its union holds its constants now`)
      continue
    }
    const shape = members[row.is]
    assert(shape, `${row.is}, the new name of ${row.was}, is a name the installed package exports`)
    assert.deepEqual(shape.constants, member.constants, `${row.was} and ${row.is} hold the same required constants`)
    assert.deepEqual(member.required.filter(field => !shape.fields.includes(field)), [], `${row.is} has every required field ${row.was} had`)
  }
  assert.deepEqual(Object.keys(members).filter(name => /Choice\d/.test(name)), [], 'no numbered union member name is left in the installed package')
  console.log(`PASS the Python changelog's table names each of the ${renamed.length} numbered union member names the published ${published.version} wheel exports, and each new name is exported by the installed package and holds the same required constants`)

  const pyQuick = quickstartOf(pyReadme, 'python')
  assert.equal(pyQuick.run[0], 'python')
  const pyFresh = join(scratch, 'py-fresh'); mkdirSync(pyFresh)
  writeFileSync(join(pyFresh, pyQuick.file), pyQuick.code)
  {
    const c = await standIn(answers(2))
    try {
      const result = await execute(python, [join(pyFresh, pyQuick.run[1]!)], c.cwd, c.env)
      assert.equal(result.status, 0, result.stdout + result.stderr)
      assert(result.stdout.includes(ANSWER), result.stdout + result.stderr)
    } finally { await c.close() }
    const out = await standIn(answers(2), false)
    try {
      const result = await execute(python, [join(pyFresh, pyQuick.run[1]!)], out.cwd, out.env)
      assert.match(result.stdout + result.stderr, /^failed \S.{20,}$/m, 'with no provider signed in the Quickstart prints the status and the reason')
    } finally { await out.close() }
  }
  await runBlocks('sdk-py/README.md python', pyBlocks, index => [python, [join(scratch, 'py-blocks', `block_${index + 1}.py`)]])
  console.log(`PASS the Quickstart of sdk-py/README.md, saved as ${pyQuick.file} and run by its own line, answers and names the reason when no provider is signed in; the ${pyBlocks.length} python blocks run as printed from the venv against the built CLI`)
} finally { clearTimeout(guard); rmSync(scratch, { recursive: true, force: true }) }
console.log('PASS the packed npm package and the built wheel and sdist, installed outside the tree, compile, load, run every README block and raise every error the READMEs document')
