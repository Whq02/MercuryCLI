import { spawn, spawnSync } from 'node:child_process'
import { constants, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { PassThrough, type Readable, type Writable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createFrameReader, createFrameWriter, type JsonRpcMessage } from '../../src/integrations/lsp/sidecarFraming.ts'
import { CHILD_WITHHELD_CREDENTIAL_ENV_VARS } from '../../src/models/sign-in/credentials/credentialEnvSpellings.ts'
import { REPO, TS_SIDECAR_ENTRY, armScratch, check, cleanup, finish, openToolDoor, section, writeProject } from './lspProofDoor.ts'

type Item = { range: { start: { line: number; character: number }; end: { line: number; character: number } }; severity: number; code?: number | string; source: string; message: string }
type Compiler = 'its own 7' | 'its own 7, installed whole' | 'its own 7 without the executable' | 'its own 7 with an executable that will not start' | 'its own 6' | 'none'

const DOOR = 'src/integrations/lsp/ts-sidecar/sidecar/workspaceCompiler.ts'
const DESK = 'src/integrations/lsp/ts-sidecar/sidecar/diagnostics.ts'
const PLATFORM = `typescript-${process.platform}-${process.arch}`
const NATIVE_HOME = path.join(REPO, 'node_modules', '@typescript', 'native')
const PLATFORM_HOME = path.join(REPO, 'node_modules', '@typescript', PLATFORM)
const CLASSIC_HOME = path.join(REPO, 'node_modules', 'typescript')
const PACKAGED = path.join(CLASSIC_HOME, 'lib', 'typescript.js')
const EXECUTABLE = path.join(PLATFORM_HOME, 'lib', process.platform === 'win32' ? 'tsc.exe' : 'tsc')
const FAKE = path.join(REPO, 'scripts', 'lsp', 'fixtures', 'fake-ts7-compiler.mjs')
const WITHHELD = CHILD_WITHHELD_CREDENTIAL_ENV_VARS[0]!

const MAIN = "import readme from './readme.md' with { type: 'text' }\nimport { limit, spare } from './lengths'\n\nexport const total: number = Math.sumPrecise([0.1, 0.2])\nexport const words: number = readme.length + limit\nexport const cache = new Map<string, number>().getOrInsert('a', 1)\n"
const LENGTHS = 'export const limit: number = 3\nexport const spare: number = 4\n'
const LENGTHS_WRONG = "export const limit: string = 'three'\nexport const spare: number = 4\n"
const NEEDS = "import { extra } from './extra'\nexport const needed: number = extra\n"
const USES = "import { size } from 'dep'\nexport const sized: number = size\n"
const SECOND = "import { count } from 'second'\nexport const counted: number = count\n"
const WIDE = "const 名前 = '😀😀'; export const n: number = 名前\nexport const sum: number = Math.sumPrecise([1, 2])\n"
const WS7: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'ws7', private: true, type: 'module' }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'es2026', module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true, types: [] }, include: ['src/**/*'] }),
  'src/ambient.d.ts': 'declare module "*" with { type: "text" } {\n  const content: string\n  export default content\n}\n',
  'src/lengths.ts': LENGTHS,
  'src/main.ts': MAIN,
  'src/readme.md': 'kept as text\n',
  'unlisted.ts': 'export const total: number = Math.sumPrecise([0.1, 0.2])\n',
}
const APP = "export function pass(value) {\n  return value\n}\nexport const sum: number = Math.sumPrecise([1, 2])\nexport const wrong: number = 'x'\n"
const VITE7: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'vite7', private: true, type: 'module' }),
  'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }),
  'tsconfig.app.json': JSON.stringify({ compilerOptions: { target: 'es2026', module: 'esnext', moduleResolution: 'bundler', strict: false, noEmit: true, types: [] }, include: ['src'] }),
  'src/app.ts': APP,
}
const REFS7: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'refs7', private: true, type: 'module' }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'es2026', module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true, types: [] }, include: ['src'], references: [{ path: './tsconfig.node.json' }] }),
  'tsconfig.node.json': JSON.stringify({ compilerOptions: { composite: true, target: 'es2026', module: 'esnext', moduleResolution: 'bundler', strict: false, types: [], emitDeclarationOnly: true, outDir: './node_modules/.tmp' }, include: ['vite.config.ts'] }),
  'src/app.ts': 'export const app: number = 1\n',
  'vite.config.ts': APP,
}
const JS7: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'js7', private: true }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { allowJs: true, checkJs: true, noEmit: true, module: 'commonjs', types: [] }, include: ['src'] }),
  'src/shapes.js': [
    '/**',
    ' * @typedef {Object} Point',
    ' * @property {number} x',
    ' * @property {number} y',
    ' */',
    '',
    '/** @enum {string} */',
    "const Colour = { Red: 'red', Blue: 'blue' }",
    '',
    '/**',
    ' * @constructor',
    ' * @param {string} name',
    ' */',
    'function Shape(name) {',
    '  this.name = name',
    '  /** @type {Point[]} */',
    '  this.points = []',
    '}',
    '',
    '/** @type {function(string): number} */',
    'const size = s => s.length',
    '',
    '/** @param {Object} bag */',
    'function keys(bag) {',
    '  return Object.keys(bag).concat(bag.anything)',
    '}',
    '',
    'module.exports = { Colour, Shape, size, keys }',
    '',
  ].join('\n'),
  'src/use.js': [
    "const { Colour, Shape, size, keys } = require('./shapes')",
    '',
    '/** @type {Colour} */',
    'const colour = Colour.Red',
    '',
    "const shape = new Shape('tri')",
    'const count = size(4) + keys({ a: 1 }).length',
    'module.exports = { colour, shape, count }',
    '',
  ].join('\n'),
}

const scratch = armScratch('lsp-workspace-ts7')
const uriOf = (file: string): string => pathToFileURL(file).href
const brief = (items: Item[] | undefined): string => (items === undefined ? 'no answer' : items.map(item => `${item.range.start.line + 1}:${item.range.start.character + 1} TS${String(item.code)}`).join(' | ') || 'none')
const languageOf = (file: string): string => (file.endsWith('.js') ? 'javascript' : 'typescript')

function workspace(name: string, files: Record<string, string>, compiler: Compiler): string {
  const root = realpathSync(writeProject(scratch, name, files))
  const modules = path.join(root, 'node_modules')
  if (compiler === 'none') return root
  mkdirSync(path.join(modules, '@typescript'), { recursive: true })
  if (compiler === 'its own 6') {
    symlinkSync(realpathSync(CLASSIC_HOME), path.join(modules, 'typescript'), 'junction')
    return root
  }
  cpSync(NATIVE_HOME, path.join(modules, 'typescript'), { recursive: true, dereference: true })
  if (compiler === 'its own 7') symlinkSync(realpathSync(PLATFORM_HOME), path.join(modules, '@typescript', PLATFORM), 'junction')
  if (compiler === 'its own 7, installed whole') cpSync(PLATFORM_HOME, path.join(modules, '@typescript', PLATFORM), { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE })
  if (compiler === 'its own 7 with an executable that will not start') {
    writeProject(modules, path.join('@typescript', PLATFORM), { 'package.json': JSON.stringify({ name: `@typescript/${PLATFORM}`, version: '7.9.9' }), [`lib/${path.basename(EXECUTABLE)}`]: 'not a program\n' })
  }
  return root
}

function ownCompilerSays(root: string, project: string = root): string[] {
  const run = spawnSync(EXECUTABLE, ['--noEmit', '--pretty', 'false', '-p', project], { cwd: root, encoding: 'utf8', windowsHide: true })
  return `${run.stdout ?? ''}${run.stderr ?? ''}`.split('\n').flatMap(line => {
    const hit = /^(.+?)\((\d+),(\d+)\): error TS(\d+):/.exec(line)
    return hit ? [`${hit[1]!.replaceAll('\\', '/')} ${hit[2]}:${hit[3]} TS${hit[4]}`] : []
  }).sort()
}

function talk(write: Writable, read: Readable) {
  const send = createFrameWriter(write)
  const waiting = new Map<number, (msg: JsonRpcMessage) => void>()
  const published: Array<{ uri: string; diagnostics: Item[] }> = []
  let nextId = 1
  const reader = createFrameReader(
    msg => {
      if (msg.method === 'textDocument/publishDiagnostics') published.push(msg.params as { uri: string; diagnostics: Item[] })
      if (typeof msg.id === 'number' && msg.method === undefined) waiting.get(msg.id)?.(msg)
    },
    error => console.log(`        protocol error: ${error.message}`),
  )
  read.on('data', (chunk: Buffer) => reader(chunk))
  const request = (method: string, params?: unknown): Promise<JsonRpcMessage> => {
    const id = nextId++
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve({ jsonrpc: '2.0', id, error: { code: -1, message: `${method} was not answered in 60 s` } }), 60_000)
      waiting.set(id, msg => {
        clearTimeout(timer)
        waiting.delete(id)
        resolve(msg)
      })
      send({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })
    })
  }
  const notify = (method: string, params?: unknown): void => send({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })
  return {
    request,
    notify,
    published,
    async begin(root: string, typescriptPath?: string): Promise<string | undefined> {
      const answer = await request('initialize', { processId: process.pid, rootUri: uriOf(root), workspaceFolders: [{ uri: uriOf(root), name: path.basename(root) }], capabilities: {}, ...(typescriptPath ? { initializationOptions: { typescriptPath } } : {}) })
      notify('initialized', {})
      return (answer.result as { serverInfo?: { version?: string } } | undefined)?.serverInfo?.version
    },
    open(file: string, text: string): void {
      notify('textDocument/didOpen', { textDocument: { uri: uriOf(file), languageId: languageOf(file), version: 1, text } })
    },
    change(file: string, text: string): void {
      notify('textDocument/didChange', { textDocument: { uri: uriOf(file), version: 2 }, contentChanges: [{ text }] })
    },
    save(file: string, text: string): void {
      writeFileSync(file, text)
      notify('textDocument/didChange', { textDocument: { uri: uriOf(file), version: 3 }, contentChanges: [{ text }] })
      notify('textDocument/didSave', { textDocument: { uri: uriOf(file) } })
    },
    async pull(file: string): Promise<Item[] | undefined> {
      const answer = await request('textDocument/diagnostic', { textDocument: { uri: uriOf(file) } })
      return (answer.result as { items?: Item[] } | undefined)?.items
    },
    async pushedAfter(file: string, from: number): Promise<Item[] | undefined> {
      const until = Date.now() + 20_000
      for (;;) {
        const hit = published.slice(from).find(entry => entry.uri === uriOf(file))
        if (hit || Date.now() > until) return hit?.diagnostics
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    },
  }
}

function sidecarProcess(root: string, cwd = root) {
  const child = spawn(process.execPath, [TS_SIDECAR_ENTRY], { cwd, env: { ...process.env, MERCURY_LSP_DEBUG: '1' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
  const client = talk(child.stdin, child.stdout)
  return {
    ...client,
    child,
    stderr: () => stderr,
    compilerPid: (): number | undefined => {
      const hit = /pid=(\d+)/.exec(stderr)
      return hit ? Number(hit[1]) : undefined
    },
    async end(): Promise<void> {
      await client.request('shutdown')
      client.notify('exit')
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5_000))])
      child.kill('SIGKILL')
    },
  }
}

async function within(ms: number, holds: () => Promise<boolean>): Promise<boolean> {
  const until = Date.now() + ms
  for (;;) {
    if (await holds()) return true
    if (Date.now() > until) return false
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

async function byAnotherProgram(act: () => void): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 1_500))
  act()
}

async function goneWithin(pid: number | undefined, ms: number): Promise<boolean> {
  if (pid === undefined) return false
  const until = Date.now() + ms
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
    if (Date.now() > until) return false
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

if (!existsSync(EXECUTABLE)) {
  check(`this tree holds the TypeScript 7 executable for ${process.platform}-${process.arch}`, false, `${EXECUTABLE} is absent; run bun install in this tree so node_modules/@typescript/${PLATFORM} is installed`)
  finish('prove-lsp-workspace-ts7')
}

section('§1 a workspace on its own TypeScript 7: the answer is its compiler\'s')
const ws7 = workspace('ws7', WS7, 'its own 7')
const main7 = path.join(ws7, 'src', 'main.ts')
const lengths7 = path.join(ws7, 'src', 'lengths.ts')
const ambient7 = path.join(ws7, 'src', 'ambient.d.ts')
check('control: the workspace is clean under its own tsc', ownCompilerSays(ws7).length === 0, ownCompilerSays(ws7).join(' | '))
const seven = sidecarProcess(ws7)
let widePosition = -1
try {
  await seven.begin(ws7, PACKAGED)
  const mark = seven.published.length
  seven.open(main7, MAIN)
  const pulledClean = await seven.pull(main7)
  check('src/main.ts, clean under its own tsc, is clean in Mercury\'s answer', pulledClean?.length === 0, `Mercury reports ${brief(pulledClean)}; a file its tsconfig lists is answered by the workspace's compiler in ${DESK} (of) through ${DOOR} (openCompilerDoor)`)
  check('src/ambient.d.ts is clean too, and the unused import in src/main.ts is not reported (a hint is not what tsc prints)', (await seven.pull(ambient7))?.length === 0 && pulledClean?.every(item => item.severity <= 2) === true, `ambient ${brief(await seven.pull(ambient7))}; main ${brief(pulledClean)}; ${DOOR} (reportable) keeps errors and warnings only`)
  const pushedClean = await seven.pushedAfter(main7, mark)
  check('the diagnostics pushed after the file opens are clean as well', pushedClean?.length === 0, `pushed ${brief(pushedClean)}; ${DESK} (schedulePublish) must ask the same door as a pull`)

  const planted = `${MAIN}export const wrong: number = 'seven'\n`
  const beforeEdit = seven.published.length
  seven.change(main7, planted)
  const pulledWrong = await seven.pull(main7)
  check('a real error planted by an unsaved edit is reported once, with the compiler\'s own code (TS2322 at 7:14)', brief(pulledWrong) === '7:14 TS2322' && pulledWrong?.[0]?.source === 'mercury-ts', `Mercury reports ${brief(pulledWrong)}; the unsaved text must reach the compiler through ${DOOR} (settle) and the packaged compiler must not be asked as well`)
  const pushedWrong = await seven.pushedAfter(main7, beforeEdit)
  check('the pushed diagnostics hold that same single error', brief(pushedWrong) === '7:14 TS2322', `pushed ${brief(pushedWrong)}`)
  seven.change(main7, MAIN)
  check('taken back, the file is clean again', (await seven.pull(main7))?.length === 0, brief(await seven.pull(main7)))

  seven.save(main7, planted)
  check('written to disk and saved, the error is in the next answer at once', brief(await seven.pull(main7)) === '7:14 TS2322', `${brief(await seven.pull(main7))}; a file that is not open is lent to the compiler with its disk text in ${DOOR} (answerFor)`)
  seven.save(main7, MAIN)
  seven.open(lengths7, LENGTHS)
  seven.save(lengths7, LENGTHS_WRONG)
  check('a dependency saved to disk changes its importer\'s answer at once (TS2322 at 5:14 in src/main.ts)', brief(await seven.pull(main7)) === '5:14 TS2322', `${brief(await seven.pull(main7))}; a saved file must be shown to the compiler again in ${DOOR} (settle)`)
  seven.save(lengths7, LENGTHS)
  check('restored, the importer is clean again', (await seven.pull(main7))?.length === 0, brief(await seven.pull(main7)))

  seven.open(lengths7, LENGTHS)
  const heldOpen = await seven.pull(lengths7)
  seven.save(lengths7, LENGTHS_WRONG)
  const afterHeldSave = await seven.pull(main7)
  check('a dependency the compiler held open with other text, then saved, changes its importer\'s answer at once', heldOpen?.length === 0 && brief(afterHeldSave) === '5:14 TS2322', `held open: ${brief(heldOpen)}; importer after the save: ${brief(afterHeldSave)}; a file that left the open set is shown to the compiler with its disk text in ${DOOR} (settle)`)
  seven.save(lengths7, LENGTHS)
  check('restored, the importer is clean again', (await seven.pull(main7))?.length === 0, brief(await seven.pull(main7)))

  await byAnotherProgram(() => writeFileSync(lengths7, LENGTHS_WRONG))
  const noticed = await within(3_000, async () => brief(await seven.pull(main7)) === '5:14 TS2322')
  check('a dependency rewritten on disk by another program 1.5 s after the last answer, with nothing told to Mercury, shows in its importer\'s answer within 3 s', noticed, `the importer still reads ${brief(await seven.pull(main7))} after 3 s; the compiler reads the disk by itself on macOS and not on Linux, so ${DOOR} (look) must tell it which listed files another program changed`)
  await byAnotherProgram(() => writeFileSync(lengths7, LENGTHS))
  check('restored the same way, the importer is clean again within 3 s', await within(3_000, async () => (await seven.pull(main7))?.length === 0), `${brief(await seven.pull(main7))}; ${DOOR} (look)`)

  const needs7 = path.join(ws7, 'src', 'needs.ts')
  const extra7 = path.join(ws7, 'src', 'extra.ts')
  writeFileSync(needs7, NEEDS)
  const unresolved = `1:${NEEDS.indexOf("'./extra'") + 1} TS2307`
  const beforeMade = brief(await seven.pull(needs7))
  await byAnotherProgram(() => writeFileSync(extra7, 'export const extra: number = 4\n'))
  const healed = await within(3_000, async () => (await seven.pull(needs7))?.length === 0)
  check('a file another program makes heals the import that failed to find it, within 3 s', beforeMade === unresolved && healed, `before it was made: ${beforeMade}; 3 s after: ${brief(await seven.pull(needs7))}; ${DOOR} (look) must name a file made in a folder of listed files to the compiler`)
  await byAnotherProgram(() => rmSync(extra7))
  check('a file another program removes breaks its importer again, within 3 s', await within(3_000, async () => brief(await seven.pull(needs7)) === unresolved), `${brief(await seven.pull(needs7))}; ${DOOR} (look) must name a removed file to the compiler`)
  rmSync(needs7)

  const uses7 = path.join(ws7, 'src', 'uses.ts')
  const dep7 = path.join(ws7, 'node_modules', 'dep')
  writeFileSync(uses7, USES)
  const uninstalled = `1:${USES.indexOf("'dep'") + 1} TS2307`
  const beforeInstall = brief(await seven.pull(uses7))
  await byAnotherProgram(() => {
    mkdirSync(dep7, { recursive: true })
    writeFileSync(path.join(dep7, 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0', types: 'index.d.ts' }))
    writeFileSync(path.join(dep7, 'index.d.ts'), 'export declare const size: number\n')
    writeFileSync(path.join(ws7, 'package.json'), JSON.stringify({ name: 'ws7', private: true, type: 'module', dependencies: { dep: '1.0.0' } }))
  })
  const installed = await within(3_000, async () => (await seven.pull(uses7))?.length === 0)
  check('a package another program installs heals the import that failed to find it, within 3 s', beforeInstall === uninstalled && installed, `before the install: ${beforeInstall}; 3 s after: ${brief(await seven.pull(uses7))}; ${DOOR} (list) must ask the compiler for its program\'s files again when a manifest, a lock file or a node_modules folder moves, and name the new ones to it`)
  await byAnotherProgram(() => writeFileSync(path.join(dep7, 'index.d.ts'), 'export declare const size: string\n'))
  check('a declaration another program rewrites under node_modules shows in its importer within 3 s (TS2322 at 2:14)', await within(3_000, async () => brief(await seven.pull(uses7)) === '2:14 TS2322'), `${brief(await seven.pull(uses7))}; ${DOOR} (look) must look at the files the compiler\'s own list names, not only the ones a tsconfig lists`)
  rmSync(uses7)

  const second7 = path.join(ws7, 'src', 'second.ts')
  const secondHome = path.join(ws7, 'node_modules', 'second')
  writeFileSync(second7, SECOND)
  const beforeSecond = brief(await seven.pull(second7))
  await byAnotherProgram(() => {
    mkdirSync(secondHome, { recursive: true })
    writeFileSync(path.join(secondHome, 'package.json'), JSON.stringify({ name: 'second', version: '1.0.0', types: 'index.d.ts' }))
    writeFileSync(path.join(secondHome, 'index.d.ts'), 'export declare const count: number\n')
  })
  seven.open(second7, SECOND)
  seven.save(second7, SECOND)
  const afterSecondSave = brief(await seven.pull(second7))
  check('a package installed with no manifest moved, then its importer saved again as Mercury saves: the first answer after the save is right', beforeSecond === `1:${SECOND.indexOf("'second'") + 1} TS2307` && afterSecondSave === 'none', `before the install: ${beforeSecond}; the first answer after the save: ${afterSecondSave}; the sidecar said: ${seven.stderr().split("\n").slice(-6).join(" / ").slice(-700)}; ${DOOR} (arrived) must name the folder of a package the compiler says it cannot find when that folder is on disk, and its tsconfig as changed: for an importer made since it started, TypeScript 7.1.0-beta finds the package only when it reads the project again`)
  rmSync(second7)

  const wide7 = path.join(ws7, 'src', 'wide.ts')
  writeFileSync(wide7, WIDE)
  const wideAnswer = await seven.pull(wide7)
  widePosition = wideAnswer?.[0]?.range.start.character ?? -1
  check('a file written after the project was listed is answered by the compiler (Math.sumPrecise is known), and its one error, after CJK text and two emoji, sits at UTF-16 column 33', brief(wideAnswer) === `1:${WIDE.indexOf('n: number') + 1} TS2322`, `${brief(wideAnswer)}; ${DOOR} must offer UTF-16 positions alone, and ${DESK} (listedByConfig) must list a new file again`)

  const unlisted = await seven.pull(path.join(ws7, 'unlisted.ts'))
  check('a file no tsconfig lists keeps the packaged compiler\'s answer, as on the candidate (it does not know Math.sumPrecise: TS2339)', brief(unlisted) === '1:35 TS2339', `${brief(unlisted)}; ${DESK} (of) sends only a file a tsconfig lists to the workspace's compiler`)

  const pid = seven.compilerPid()
  check('the sidecar says which compiler answers and names its process', pid !== undefined && /diagnostics by the workspace's typescript@7\./.test(seven.stderr()), seven.stderr().slice(-400))
  await seven.end()
  check('after shutdown the compiler\'s process is gone', await goneWithin(pid, 5_000), `pid ${String(pid)} is still alive; ${DOOR} (stop) closes its stdin and ends it`)
} finally {
  seven.child.kill('SIGKILL')
}

const killed = sidecarProcess(ws7)
try {
  await killed.begin(ws7, PACKAGED)
  await killed.pull(main7)
  const pid = killed.compilerPid()
  killed.child.kill('SIGKILL')
  check('after the sidecar is killed the compiler\'s process is gone too', await goneWithin(pid, 5_000), `pid ${String(pid)} outlived its sidecar; the compiler must be started with the sidecar's pipe as its stdin so it ends when the pipe closes`)
} finally {
  killed.child.kill('SIGKILL')
}

function farName(wanted: number): string {
  const base = realpathSync(scratch)
  let name = `far-${wanted}`
  while (path.join(base, name).length < wanted) name = path.join(name, 'd'.repeat(Math.max(1, Math.min(40, wanted - path.join(base, name).length - 1))))
  return name
}

for (const wanted of [200, 262]) {
  const far = workspace(farName(wanted), WS7, 'its own 7, installed whole')
  const farTsc = path.join(far, 'node_modules', '@typescript', PLATFORM, 'lib', path.basename(EXECUTABLE))
  const distant = sidecarProcess(far, scratch)
  try {
    await distant.begin(far, PACKAGED)
    const answer = await distant.pull(path.join(far, 'src', 'main.ts'))
    const own = answer?.length === 0 && /diagnostics by the workspace's typescript@7\./.test(distant.stderr())
    const fellBack = answer !== undefined && answer.length > 0 && /the workspace's compiler is gone/.test(distant.stderr())
    if (wanted === 200) check(`at a workspace root of ${far.length} characters, with its tsc at ${farTsc.length}, the workspace\'s own compiler answers`, own, `${brief(answer)}; ${distant.stderr().slice(-300)}; ${DOOR} (executableOf) must hand tsc its plain path: under a \\\\?\\ path TypeScript 7.1.0-beta on Windows does not find its own lib folder`)
    else check(`at a workspace root of ${far.length} characters, with its tsc at ${farTsc.length}, an answer still comes: its own compiler\'s where the system starts a program that far down, else the packaged compiler\'s with the debug log saying why`, own || fellBack, `${brief(answer)}; ${distant.stderr().slice(-300)}; ${DOOR} (executableOf, drop)`)
    await distant.end()
  } finally {
    distant.child.kill('SIGKILL')
  }
}

section('§2 JavaScript checked through JSDoc on TypeScript 7: Mercury\'s answer is its tsc\'s, line for line')
const js7 = workspace('js7', JS7, 'its own 7')
const expectedJs = ownCompilerSays(js7)
const script = sidecarProcess(js7)
try {
  await script.begin(js7, PACKAGED)
  const answered: string[] = []
  for (const rel of ['src/shapes.js', 'src/use.js']) {
    for (const item of (await script.pull(path.join(js7, rel))) ?? []) answered.push(`${rel} ${item.range.start.line + 1}:${item.range.start.character + 1} TS${String(item.code)}`)
  }
  check('control: its own tsc reports errors in both files', expectedJs.some(line => line.startsWith('src/shapes.js')) && expectedJs.some(line => line.startsWith('src/use.js')), expectedJs.join(' | '))
  check(`Mercury reports the same ${expectedJs.length} errors at the same places`, JSON.stringify(answered.sort()) === JSON.stringify(expectedJs), `tsc: ${expectedJs.join(' | ')} · Mercury: ${answered.join(' | ')}`)
  await script.end()
} finally {
  script.child.kill('SIGKILL')
}

section('§3 a root whose tsconfig.json only refers to tsconfig.app.json (as Vite writes it): the file the referred project lists is answered by its compiler, under that project\'s options')
const vite7 = workspace('vite7', VITE7, 'its own 7')
const expectedApp = ownCompilerSays(vite7, path.join(vite7, 'tsconfig.app.json'))
const vite = sidecarProcess(vite7)
try {
  await vite.begin(vite7, PACKAGED)
  const app = await vite.pull(path.join(vite7, 'src', 'app.ts'))
  check('control: tsc -p tsconfig.app.json reports the one real error, and neither the untyped parameter (strict is off there) nor Math.sumPrecise', JSON.stringify(expectedApp) === JSON.stringify(['src/app.ts 5:14 TS2322']), expectedApp.join(' | '))
  check('Mercury reports that one error and no other', brief(app) === '5:14 TS2322', `${brief(app)}; a file listed by a project the nearest tsconfig refers to is the workspace compiler's in ${DESK} (listedByConfig)`)
  await vite.end()
} finally {
  vite.child.kill('SIGKILL')
}

const refs7 = workspace('refs7', REFS7, 'its own 7')
const expectedNode = ownCompilerSays(refs7, path.join(refs7, 'tsconfig.node.json'))
const refs = sidecarProcess(refs7)
try {
  await refs.begin(refs7, PACKAGED)
  const config = await refs.pull(path.join(refs7, 'vite.config.ts'))
  check('control: where tsconfig.json lists src and refers to tsconfig.node.json, tsc -p tsconfig.node.json reports the one real error in vite.config.ts', JSON.stringify(expectedNode) === JSON.stringify(['vite.config.ts 5:14 TS2322']), expectedNode.join(' | '))
  check('Mercury reports that one error for vite.config.ts, which the nearest tsconfig does not list and the project it refers to does', brief(config) === '5:14 TS2322', `${brief(config)}; ${DESK} (listedByConfig) reads the lists of the projects the nearest tsconfig refers to`)
  await refs.end()
} finally {
  refs.child.kill('SIGKILL')
}

section('§4 a workspace on its own TypeScript 6, and one with none: the candidate\'s road, no second process')
const ws6 = workspace('ws6', { ...WS7, 'src/wide.ts': WIDE }, 'its own 6')
const six = sidecarProcess(ws6)
let packagedMain: Item[] | undefined
let packagedAmbient: Item[] | undefined
try {
  const version = await six.begin(ws6)
  six.open(path.join(ws6, 'src', 'main.ts'), MAIN)
  packagedMain = await six.pull(path.join(ws6, 'src', 'main.ts'))
  packagedAmbient = await six.pull(path.join(ws6, 'src', 'ambient.d.ts'))
  const wide6 = await six.pull(path.join(ws6, 'src', 'wide.ts'))
  check('the workspace\'s own TypeScript 6 answers, as on the candidate (TS2339 on Math.sumPrecise, three TS1005 in the ambient file)', version?.startsWith('6.') === true && packagedMain?.some(item => item.code === 2339) === true && packagedAmbient?.filter(item => item.code === 1005).length === 3, `server ${String(version)} · main ${brief(packagedMain)} · ambient ${brief(packagedAmbient)}`)
  check('the error after CJK text and two emoji sits at the same column in both workspaces', wide6?.[0]?.range.start.character === widePosition && widePosition === WIDE.indexOf('n: number'), `TypeScript 6 says ${String(wide6?.[0]?.range.start.character)}, TypeScript 7 says ${String(widePosition)}, the text says ${WIDE.indexOf('n: number')}`)
  check('no second compiler is started for it', !/the workspace's/.test(six.stderr()), six.stderr().slice(-300))
  await six.end()
} finally {
  six.child.kill('SIGKILL')
}
const bare = workspace('bare', WS7, 'none')
const none = sidecarProcess(bare)
try {
  await none.begin(bare, PACKAGED)
  const answer = await none.pull(path.join(bare, 'src', 'main.ts'))
  check('with no typescript in the workspace the packaged compiler answers as it does today, and nothing else is started', brief(answer) === brief(packagedMain) && !/the workspace's/.test(none.stderr()), `${brief(answer)} against ${brief(packagedMain)}`)
  await none.end()
} finally {
  none.child.kill('SIGKILL')
}

section('§5 a TypeScript 7 workspace whose executable is missing or will not start: the packaged compiler answers, as on the candidate')
const noExe = workspace('no-exe', WS7, 'its own 7 without the executable')
const missing = sidecarProcess(noExe)
try {
  await missing.begin(noExe, PACKAGED)
  const answer = await missing.pull(path.join(noExe, 'src', 'main.ts'))
  check(`without the package for ${process.platform}-${process.arch} the packaged compiler answers`, brief(answer) === brief(packagedMain), `${brief(answer)} against ${brief(packagedMain)}`)
  check('the sidecar says why', new RegExp(`has no executable for ${process.platform}-${process.arch}`).test(missing.stderr()), missing.stderr().slice(-300))
  await missing.end()
} finally {
  missing.child.kill('SIGKILL')
}
const badExe = workspace('bad-exe', WS7, 'its own 7 with an executable that will not start')
const broken = sidecarProcess(badExe)
try {
  await broken.begin(badExe, PACKAGED)
  const answers = [await broken.pull(path.join(badExe, 'src', 'main.ts')), await broken.pull(path.join(badExe, 'src', 'main.ts')), await broken.pull(path.join(badExe, 'src', 'main.ts'))]
  check('an executable that will not start costs no answer: three requests, three answers from the packaged compiler', answers.every(answer => brief(answer) === brief(packagedMain)), answers.map(brief).join(' · '))
  const symbols = await broken.request('textDocument/documentSymbol', { textDocument: { uri: uriOf(path.join(badExe, 'src', 'main.ts')) } })
  check('the sidecar is alive after it', Array.isArray(symbols.result), JSON.stringify(symbols.error ?? null))
  await broken.end()
} finally {
  broken.child.kill('SIGKILL')
}

section('§6 the door, with a compiler planted in its place: what it is given, how long it is waited for, how often it is started')
const { runTsLspSidecar } = await import('../../src/integrations/lsp/ts-sidecar/sidecar.ts')
const planted = workspace('planted', WS7, 'none')
const plantedMain = path.join(planted, 'src', 'main.ts')
process.env.FAKE_TS7_MARKER = 'reaches the compiler'
process.env.FAKE_TS7_WITHHELD = CHILD_WITHHELD_CREDENTIAL_ENV_VARS.join(',')

let plantedRuns = 0
function sidecarInProcess(mode: string, seam: { deadlineMs?: number; lookEveryMs?: number; relistEveryMs?: number } = {}) {
  const lister = path.join(scratch, `program-${++plantedRuns}.txt`)
  writeFileSync(lister, '')
  const starts = path.join(scratch, `starts-${mode}.txt`)
  writeFileSync(starts, '')
  const toSidecar = new PassThrough()
  const fromSidecar = new PassThrough()
  const lines: string[] = []
  const ended = runTsLspSidecar(toSidecar, fromSidecar, { typescriptPath: PACKAGED, workspaceCompiler: { version: '7.9.9', command: process.execPath, args: [FAKE, mode, starts], list: [FAKE, 'lists', lister], ...seam }, log: line => lines.push(line) })
  return {
    ...talk(toSidecar, fromSidecar),
    lines,
    lister,
    started: (): number => readFileSync(starts, 'utf8').split('\n').filter(Boolean).length,
    async end(): Promise<void> {
      toSidecar.end()
      await ended
    },
  }
}

const withheldBefore = process.env[WITHHELD]
process.env[WITHHELD] = 'planted-by-prove-lsp-workspace-ts7'
const answering = sidecarInProcess('answers')
await answering.begin(planted)
answering.open(plantedMain, MAIN)
const fromFake = await answering.pull(plantedMain)
const seen = ((): { text?: string; marker?: string; withheld?: string[] } => {
  try {
    return JSON.parse(fromFake?.[0]?.message ?? '{}') as { text?: string; marker?: string; withheld?: string[] }
  } catch {
    return {}
  }
})()
check('the planted compiler\'s error is the answer, under Mercury\'s own source name, and its hint is dropped', fromFake?.length === 1 && fromFake[0]?.code === 7999 && fromFake[0]?.source === 'mercury-ts', JSON.stringify(fromFake))
check('the compiler is given the text Mercury holds for the open file', seen.text === MAIN, `it holds ${JSON.stringify(seen.text)?.slice(0, 120)}`)
check(`its environment is the one Mercury gives a language server: ${WITHHELD}, set in this process, is absent in the child; a plain variable is there`, seen.marker === 'reaches the compiler' && Array.isArray(seen.withheld) && seen.withheld.length === 0, `marker ${JSON.stringify(seen.marker)} · withheld names present ${JSON.stringify(seen.withheld)}; ${DOOR} (start) must start it with languageServerEnv()`)
await answering.end()
if (withheldBefore === undefined) delete process.env[WITHHELD]
else process.env[WITHHELD] = withheldBefore

const silent = sidecarInProcess('silent', { deadlineMs: 1_000 })
await silent.begin(planted)
silent.open(plantedMain, MAIN)
let answered = false
const asked = Date.now()
const slowPull = silent.pull(plantedMain).then(items => {
  answered = true
  return items
})
const symbols = await silent.request('textDocument/documentSymbol', { textDocument: { uri: uriOf(plantedMain) } })
await new Promise(resolve => setTimeout(resolve, 0))
const stillWaiting = !answered
const slowAnswer = await slowPull
check('a compiler that does not answer does not hold the sidecar: document symbols asked meanwhile are answered while the diagnostics request still waits', Array.isArray(symbols.result) && stillWaiting, `symbols ${Array.isArray(symbols.result) ? 'answered' : 'not answered'}; the diagnostics request had ${stillWaiting ? 'not ' : ''}been answered by then`)
check('at its deadline (1 s here, 30 s in the product) the packaged compiler answers that request', brief(slowAnswer) === brief(packagedMain) && Date.now() - asked >= 1_000, `${brief(slowAnswer)} after ${Date.now() - asked} ms`)
await silent.end()

const exiting = sidecarInProcess('exits')
await exiting.begin(planted)
const afterExits = [await exiting.pull(plantedMain), await exiting.pull(plantedMain), await exiting.pull(plantedMain)]
check('a compiler that exits is started once more and then left alone: three requests, two starts, three answers from the packaged compiler', exiting.started() === 2 && afterExits.every(answer => brief(answer) === brief(packagedMain)), `${exiting.started()} starts · ${afterExits.map(brief).join(' · ')}`)
await exiting.end()

const utf8 = sidecarInProcess('utf8')
await utf8.begin(planted)
check('a compiler that would count positions in UTF-8 is not used', brief(await utf8.pull(plantedMain)) === brief(packagedMain) && utf8.lines.some(line => /UTF-16/.test(line)), utf8.lines.join(' · ').slice(-300))
await utf8.end()

const HOLDS = "import { held } from 'holds'\nexport const kept: number = held\n"
const OTHER_OPEN = "import { dep } from './dep'\nexport const held: number = dep\n"
const looking = workspace('looking', { ...WS7, 'src/quiet/note.txt': 'no source here\n', 'other/tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['src'] }), 'other/src/open.ts': OTHER_OPEN, 'other/src/dep.ts': 'export const dep: number = 1\n', 'node_modules/dep/package.json': JSON.stringify({ name: 'dep', version: '1.0.0', types: 'index.d.ts' }), 'node_modules/dep/index.d.ts': 'export declare const size: number\n', 'node_modules/broken/package.json': JSON.stringify({ name: 'broken', version: '1.0.0' }), 'src/arrives.ts': "import { late } from 'arrives'\nexport const later: number = late\n", 'src/broken.ts': "import { part } from 'broken'\nexport const parted: number = part\n", 'src/holds.ts': HOLDS }, 'none')
const at = (...parts: string[]): string => path.join(looking, ...parts)
type Told = Array<Array<{ uri: string; type: number }>>
const toldIn = (items: Item[] | undefined): Told => {
  try {
    return (JSON.parse(items?.[0]?.message ?? '{}') as { told?: Told }).told ?? []
  } catch {
    return []
  }
}
const placed = (change: Told[number][number]): string => `${path.relative(looking, fileURLToPath(change.uri)).replaceAll('\\', '/')} ${change.type}`
const ordered = (batch: Told[number] | undefined): string => (batch ?? []).map(placed).join(', ') || 'nothing'
const named = (told: Told): string => told.map(batch => batch.map(change => `${path.relative(looking, fileURLToPath(change.uri)).replaceAll('\\', '/')} ${change.type}`).sort().join(', ')).join(' | ') || 'nothing'

const looker = sidecarInProcess('answers', { lookEveryMs: 0, relistEveryMs: 60_000 })
await looker.begin(looking)
const atFirst = toldIn(await looker.pull(at('src', 'main.ts')))
writeFileSync(at('src', 'lengths.ts'), LENGTHS_WRONG)
writeFileSync(at('src', 'made.ts'), 'export const made: number = 1\n')
rmSync(at('src', 'ambient.d.ts'))
const afterwards = toldIn(await looker.pull(at('src', 'main.ts')))
check('before an ask the door looks at the files its project lists and tells the compiler, in one notification, what another program changed (2), made (1) and removed (3)', atFirst.length === 0 && named(afterwards) === 'src/ambient.d.ts 3, src/lengths.ts 2, src/made.ts 1', `told at the first ask: ${named(atFirst)}; after the three: ${named(afterwards)}; ${DOOR} (look) must stat the listed files and their folders and send workspace/didChangeWatchedFiles`)
await looker.end()

const holding = sidecarInProcess('answers', { lookEveryMs: 60_000 })
await holding.begin(looking)
await holding.pull(at('src', 'main.ts'))
writeFileSync(at('src', 'lengths.ts'), LENGTHS)
const insideInterval = toldIn(await holding.pull(at('src', 'main.ts')))
check('inside its interval (2 s in the product, 60 s here) a second ask does not look again: nothing is told', insideInterval.length === 0, named(insideInterval))
await holding.end()

const second = sidecarInProcess('answers', { lookEveryMs: 0, relistEveryMs: 60_000 })
await second.begin(looking)
second.open(at('other', 'src', 'open.ts'), OTHER_OPEN)
await second.pull(at('src', 'main.ts'))
writeFileSync(at('other', 'src', 'dep.ts'), "export const dep: string = 'moved'\n")
const firstThere = toldIn(await second.pull(at('other', 'src', 'open.ts')))
check('a project is looked at before the compiler is first shown a file of it: with a document of a second project open, a file of that project rewritten before the first ask about it is told at that ask', named(firstThere) === 'other/src/dep.ts 2', `${named(firstThere)}; ${DOOR} (look) must look at the projects behind every file it shows the compiler, the open documents among them, not the asked file alone`)
await second.end()

const relisting = sidecarInProcess('answers', { lookEveryMs: 0, relistEveryMs: 0 })
await relisting.begin(looking)
await relisting.pull(at('src', 'main.ts'))
writeFileSync(at('src', 'quiet', 'first.ts'), 'export const first: number = 1\n')
const listedAgain = toldIn(await relisting.pull(at('src', 'main.ts')))
check('a first file made in a folder that held no listed file is told as made once the list is read again (when it is 30 s old in the product, at every look here)', named(listedAgain) === 'src/quiet/first.ts 1', `${named(listedAgain)}; no folder the door stats moves for such a file, so ${DOOR} (look) must read the project\'s list again by its age`)
await relisting.end()

const programOf = (...files: string[]): string => files.map(file => `${file}\n`).join('')
const dependency = at('node_modules', 'dep', 'index.d.ts')
const reading = sidecarInProcess('answers', { lookEveryMs: 0, relistEveryMs: 60_000 })
writeFileSync(reading.lister, programOf(at('src', 'main.ts'), at('src', 'lengths.ts'), dependency))
await reading.begin(looking)
await reading.pull(at('src', 'main.ts'))
const listTaken = await within(5_000, async () => reading.lines.some(line => /lists 3 files/.test(line)))
writeFileSync(dependency, 'export declare const size: string\n')
const rewrittenTold = toldIn(await reading.pull(at('src', 'main.ts')))
check('the door asks the compiler which files its program reads, and a declaration among them under node_modules, rewritten by another program, is told as changed', listTaken && named(rewrittenTold) === 'node_modules/dep/index.d.ts 2', `the compiler\'s list was ${listTaken ? '' : 'not '}taken; told: ${named(rewrittenTold)}; ${DOOR} (list) must run the compiler with --project <tsconfig> --listFilesOnly, off the request path, and look at those files too`)
await reading.end()

const later = at('node_modules', 'later', 'index.d.ts')
const listsOf = (lines: string[]): number => lines.filter(line => /lists \d+ files/.test(line)).length
const installing = sidecarInProcess('answers', { lookEveryMs: 0, relistEveryMs: 60_000 })
writeFileSync(installing.lister, programOf(at('src', 'main.ts'), at('src', 'lengths.ts')))
await installing.begin(looking)
await installing.pull(at('src', 'main.ts'))
await within(5_000, async () => listsOf(installing.lines) === 1)
mkdirSync(path.dirname(later), { recursive: true })
writeFileSync(at('node_modules', 'later', 'package.json'), JSON.stringify({ name: 'later', version: '1.0.0', types: 'index.d.ts' }))
writeFileSync(later, 'export declare const late: number\n')
writeFileSync(installing.lister, programOf(at('src', 'main.ts'), at('src', 'lengths.ts'), later))
await installing.pull(at('src', 'main.ts'))
const listedAfterInstall = await within(5_000, async () => listsOf(installing.lines) === 2)
const installTold = toldIn(await installing.pull(at('src', 'main.ts')))
check('a package that arrives in node_modules after its import failed: the folder that moved makes the door ask for the compiler\'s list again, and the declaration it now names is told as changed and as made at the next ask', listedAfterInstall && named(installTold) === 'node_modules/later/index.d.ts 1, node_modules/later/index.d.ts 2', `the list was ${listedAfterInstall ? '' : 'not '}asked for again; told: ${named(installTold)}; ${DOOR} (look) must ask for the list again when a node_modules folder above the project moves, and took must name what is new and was touched since the compiler started`)
writeFileSync(installing.lister, programOf(at('src', 'main.ts'), at('src', 'lengths.ts'), later, dependency))
writeFileSync(at('package.json'), JSON.stringify({ name: 'ws7', private: true, type: 'module', dependencies: { later: '1.0.0' } }))
const manifestTold = toldIn(await installing.pull(at('src', 'main.ts')))
const listedAfterManifest = await within(5_000, async () => listsOf(installing.lines) === 3)
check('a manifest another program rewrites is told as changed, and the list is asked for once more', listedAfterManifest && named(manifestTold) === 'node_modules/later/index.d.ts 1, node_modules/later/index.d.ts 2 | package.json 2', `the list was ${listedAfterManifest ? '' : 'not '}asked for a third time; told: ${named(manifestTold)}; ${DOOR} (dependencyMarks, lookAt)`)
const laterListTold = toldIn(await installing.pull(at('src', 'main.ts')))
check('a file a later list names and the last did not is told as changed and then as made, however old the file is: the compiler may hold an older copy of it', ordered(laterListTold.at(-1)) === 'node_modules/dep/index.d.ts 2, node_modules/dep/index.d.ts 1' && laterListTold.length === 3, `the last message: ${ordered(laterListTold.at(-1))}; all of them: ${named(laterListTold)}; ${DOOR} (took, look) must tell a file the door first stamps as changed and then as made, with no clock: asked with file watching offered, so that it reads nothing by itself, TypeScript 7.1.0-beta reads a file it holds again for changed and not for made, and drops a changed that follows a made for the same file`)
await installing.end()

const writing = sidecarInProcess('answers', { lookEveryMs: 0, relistEveryMs: 60_000 })
await writing.begin(looking)
await writing.pull(at('src', 'main.ts'))
await within(5_000, async () => listsOf(writing.lines) === 1)
writing.open(at('src', 'lengths.ts'), LENGTHS)
writing.save(at('src', 'lengths.ts'), LENGTHS_WRONG)
await writing.pull(at('src', 'main.ts'))
const afterFirstWrite = await within(5_000, async () => listsOf(writing.lines) === 2)
writing.open(at('src', 'lengths.ts'), LENGTHS_WRONG)
writing.save(at('src', 'lengths.ts'), LENGTHS)
await writing.pull(at('src', 'main.ts'))
writing.open(at('src', 'lengths.ts'), LENGTHS)
writing.save(at('src', 'lengths.ts'), `import './quiet/first'\n${LENGTHS}`)
await writing.pull(at('src', 'main.ts'))
const afterNewImport = await within(5_000, async () => listsOf(writing.lines) >= 3)
await new Promise(resolve => setTimeout(resolve, 400))
check('a file Mercury writes costs one list the first time, none when what it imports is unchanged, and one when it imports something new: three writes, two lists after the first', afterFirstWrite && afterNewImport && listsOf(writing.lines) === 3, `${listsOf(writing.lines)} lists in all (3 wanted: the first look, the first write, the write with a new import); ${DOOR} (importsMoved) must compare what a written file imports before it asks for the list again`)
await writing.end()

const unlisting = sidecarInProcess('answers', { lookEveryMs: 0, relistEveryMs: 60_000 })
rmSync(unlisting.lister)
await unlisting.begin(looking)
const answeredUnlisted = await unlisting.pull(at('src', 'main.ts'))
const saidSo = await within(5_000, async () => unlisting.lines.some(line => /did not list/.test(line)))
writeFileSync(at('src', 'lengths.ts'), LENGTHS_WRONG)
const unlistedTold = toldIn(await unlisting.pull(at('src', 'main.ts')))
check('with a compiler that cannot list its program nothing fails: the ask is answered, the listed files are still looked at, and the debug log says the list was not had', answeredUnlisted?.length === 1 && saidSo && named(unlistedTold) === 'src/lengths.ts 2', `answered ${String(answeredUnlisted?.length)} item(s); the log ${saidSo ? 'says so' : 'is silent'}; told: ${named(unlistedTold)}; ${DOOR} (list) must fall back to the listed files`)
await unlisting.end()

const seenBy = (items: Item[] | undefined): { told: Told; asks: number } => {
  try {
    const seen = JSON.parse(items?.[0]?.message ?? '{}') as { told?: Told; asks?: number }
    return { told: seen.told ?? [], asks: seen.asks ?? -1 }
  } catch {
    return { told: [], asks: -1 }
  }
}
const arriving = sidecarInProcess('missing', { lookEveryMs: 60_000 })
await arriving.begin(looking)
const absent = await arriving.pull(at('src', 'arrives.ts'))
await within(5_000, async () => listsOf(arriving.lines) === 1)
check('a package the compiler cannot find and the disk does not hold is asked about once and answered as it stands', absent?.[0]?.code === 2307 && seenBy(absent).asks === 1 && seenBy(absent).told.length === 0, `code ${String(absent?.[0]?.code)} after ${seenBy(absent).asks} ask(s); told: ${named(seenBy(absent).told)}`)
mkdirSync(at('node_modules', 'arrives'), { recursive: true })
writeFileSync(at('node_modules', 'arrives', 'package.json'), JSON.stringify({ name: 'arrives', version: '1.0.0', types: 'index.d.ts' }))
writeFileSync(at('node_modules', 'arrives', 'index.d.ts'), 'export declare const late: number\n')
const arrivedAnswer = await arriving.pull(at('src', 'arrives.ts'))
check('the first answer after the package arrives is right: the door names its folder as made and the project\'s tsconfig as changed in one message, and asks once more', arrivedAnswer?.[0]?.code === 7999 && named(seenBy(arrivedAnswer).told) === 'node_modules/arrives 1, tsconfig.json 2' && seenBy(arrivedAnswer).asks === 3, `code ${String(arrivedAnswer?.[0]?.code)} after ${seenBy(arrivedAnswer).asks} asks in all (3 wanted); told: ${named(seenBy(arrivedAnswer).told)}; ${DOOR} (arrived) must read the failing specifier at the diagnostic\'s range, find node_modules/<name> on disk, name it as made and ask again`)
const listedAtArrival = await within(5_000, async () => listsOf(arriving.lines) === 2)
check('an arrival asks for the compiler\'s list again, with no look due and no mark read', listedAtArrival, `${listsOf(arriving.lines)} list(s) 5 s after the arrival (2 wanted); ${DOOR} (answerFor) must ask for the list when arrived names a folder: the compiler has just read files the door holds no stamp for`)
const stillBroken = await arriving.pull(at('src', 'broken.ts'))
const brokenAgain = await arriving.pull(at('src', 'broken.ts'))
check('a package that is on disk and still cannot be found is named once, not at every ask', stillBroken?.[0]?.code === 2307 && seenBy(stillBroken).asks === 5 && seenBy(brokenAgain).asks === 6 && named(seenBy(brokenAgain).told) === 'node_modules/arrives 1, tsconfig.json 2 | node_modules/broken 1, tsconfig.json 2', `${seenBy(stillBroken).asks} asks after its first answer (5 wanted), ${seenBy(brokenAgain).asks} after its second (6 wanted); told: ${named(seenBy(brokenAgain).told)}; ${DOOR} (arrived) must remember the stamp it named a folder at`)
await arriving.end()

const HELD_FIRST = 'export declare const held: number\n'
const HELD_REWRITTEN = 'export declare const held: string\n'
const heldBy = (items: Item[] | undefined): string => {
  try {
    return String((JSON.parse(items?.[0]?.message ?? '{}') as { declaration?: unknown }).declaration)
  } catch {
    return 'unreadable'
  }
}
const holdsDeclaration = at('node_modules', 'holds', 'index.d.ts')
const rewriting = sidecarInProcess('missing', { lookEveryMs: 0, relistEveryMs: 60_000 })
writeFileSync(rewriting.lister, programOf(at('src', 'main.ts'), at('src', 'lengths.ts')))
await rewriting.begin(looking)
await rewriting.pull(at('src', 'holds.ts'))
await within(5_000, async () => listsOf(rewriting.lines) === 1)
mkdirSync(path.dirname(holdsDeclaration), { recursive: true })
writeFileSync(at('node_modules', 'holds', 'package.json'), JSON.stringify({ name: 'holds', version: '1.0.0', types: 'index.d.ts' }))
writeFileSync(holdsDeclaration, HELD_FIRST)
const firstHeld = await rewriting.pull(at('src', 'holds.ts'))
await within(5_000, async () => listsOf(rewriting.lines) === 2)
writeFileSync(holdsDeclaration, HELD_REWRITTEN)
writeFileSync(rewriting.lister, programOf(at('src', 'main.ts'), at('src', 'lengths.ts'), holdsDeclaration))
writeFileSync(at('package.json'), JSON.stringify({ name: 'ws7', private: true, type: 'module', dependencies: { holds: '1.0.0' } }))
let lastHeld: Item[] | undefined
const rewriteShown = await within(3_000, async () => {
  lastHeld = await rewriting.pull(at('src', 'holds.ts'))
  return heldBy(lastHeld) === HELD_REWRITTEN
})
check('a package arrives and the first answer is right; its declaration is rewritten before a list has named it; the importer\'s answer shows the rewrite within 3 s', firstHeld?.[0]?.code === 7999 && heldBy(firstHeld) === HELD_FIRST && rewriteShown, `the first answer: code ${String(firstHeld?.[0]?.code)} on ${JSON.stringify(heldBy(firstHeld))}; 3 s after the rewrite the compiler still holds ${JSON.stringify(heldBy(lastHeld))}; it was told: ${named(seenBy(lastHeld).told)}; ${DOOR} (took, look) must tell a file the door first stamps as changed and then as made, since the compiler may have read it before the door did`)
await rewriting.end()

section('§7 through the tools, in a workspace on its own TypeScript 7')
process.env.MERCURY_LSP_SIDECAR_ENTRY = TS_SIDECAR_ENTRY
const tooled = workspace('tooled', WS7, 'its own 7')
const tooledMain = path.join(tooled, 'src', 'main.ts')
const door = await openToolDoor(tooled)
try {
  const clean = await door.drive({ operation: 'diagnostics', filePath: tooledMain })
  check('LspRead diagnostics on src/main.ts reports none', !clean.isError && clean.data?.resultCount === 0, clean.text)
  writeFileSync(tooledMain, `${MAIN}export const wrong: number = 'seven'\n`)
  const wrong = await door.drive({ operation: 'diagnostics', filePath: tooledMain })
  check('with an error written to the file it reports that one error (2322) and none the packaged compiler would add (2339, 2550)', !wrong.isError && wrong.data?.resultCount === 1 && /2322/.test(wrong.text) && !/2339|2550/.test(wrong.text), wrong.text)
  const rename = await door.driveNamed('LspRename', { filePath: path.join(tooled, 'src', 'lengths.ts'), line: 1, character: 14, newName: 'bound' })
  check('LspRename still previews from the packaged compiler: limit becomes bound in src/lengths.ts and src/main.ts', !rename.isError && rename.data?.fileCount === 2, rename.text)
} finally {
  await door.close()
}

section('§8 the health row says which compiler answers')
const HEALTH = 'src/platform/health/sections/runtime/lsp.ts'
const WORDS = 'src/integrations/lsp/builtinServers.ts'
const { lspCheck } = await import('../../src/platform/health/sections/runtime/lsp.ts')
const harness = await import('../ast-tools/lib/harness.ts')
async function healthIn(root: string): Promise<string> {
  await harness.enterRoot(root)
  return (await lspCheck().run()).evidence
}
const ownHealth = await healthIn(tooled)
check('in a workspace on its own TypeScript 7: typescript@6.x · diagnostics by the project\'s typescript@7.x', /typescript@6\.[^ ]+ · diagnostics by the project's typescript@7\.[^ ]+/.test(ownHealth), `${ownHealth}; projectCompilerEvidence in ${WORDS} writes it from probeBuiltinTsServer().projectCompiler, and ${HEALTH} prints it`)
const absentHealth = await healthIn(noExe)
check(`where the project's executable is missing: the project's typescript@7.x has no executable for ${process.platform}-${process.arch}, so 6.x answers; run the project's install on this machine`, new RegExp(`the project's typescript@7\\.[^ ]+ has no executable for ${process.platform}-${process.arch}, so 6\\.[^ ]+ answers; run the project's install on this machine`).test(absentHealth), `${absentHealth}; projectCompilerEvidence in ${WORDS}`)
const classicHealth = await healthIn(ws6)
check('in a workspace on TypeScript 6 the row is the candidate\'s: typescript@6.x and no word of a project compiler', /typescript@6\./.test(classicHealth) && !/project's/.test(classicHealth), classicHealth)
const { builtDist } = await import('../lib/builtProduct.ts')
const { nodeBinPath } = await import('../lib/nodeBin.ts')
function builtHealthIn(root: string): string {
  const ran = spawnSync(nodeBinPath(), [builtDist(), 'health', '--json'], { cwd: root, env: process.env, encoding: 'utf8', timeout: 120_000, windowsHide: true })
  try {
    const report = JSON.parse(ran.stdout) as { sections?: Array<{ checks?: Array<{ id?: string; evidence?: string }> }> }
    return report.sections?.flatMap(part => part.checks ?? []).find(row => row.id === 'lsp')?.evidence ?? `no lsp row; rc ${String(ran.status)}`
  } catch {
    return `no report; rc ${String(ran.status)} ${ran.stderr.slice(-300)}`
  }
}
const builtOwn = builtHealthIn(tooled)
check('the built bundle prints that row with the packaged compiler\'s own version (mercury health --json in that workspace)', /typescript@6\.[^ ]+ · diagnostics by the project's typescript@7\.[^ ]+/.test(builtOwn), `${builtOwn}; projectCompilerEvidence in ${WORDS} takes the version the probe holds, which the bundle reads from vendor.json`)
const builtBare = builtHealthIn(bare)
check('with no typescript in the workspace the built bundle names the packaged compiler\'s version as well: typescript@6.x, not typescript@?', /typescript@6\.[^ ?]+/.test(builtBare) && !builtBare.includes('typescript@?'), `${builtBare}; ${HEALTH} must take the version probeBuiltinTsServer() holds, which the bundle reads from vendor.json: its packaged copy has no package.json beside it`)

section('§9 mercury://ide/typescript/project says which compiler answers, in the health row\'s own words')
const ADAPTER = 'src/integrations/resources/adapters/ide.ts'
const LEAD = 'mercury-ts lane available · '
const TAIL = ' — diagnostics/definitions/references over .ts/.tsx/.js/.jsx via LspRead'
const { resolveResource } = await import('../../src/integrations/resources/registry.ts')
const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.ts')
async function resourceIn(root: string): Promise<string> {
  await harness.enterRoot(root)
  const answer = await resolveResource('mercury://ide/typescript/project', { owner: makeOwnerKey({ workspace: root, sessionId: 'lsp-workspace-ts7', lane: 'main' }), cwd: root })
  return answer.state === 'ok' ? answer.resource.summary : `not ok: ${answer.note}`
}
const evidenceOf = (summary: string): string => (summary.startsWith(LEAD) && summary.endsWith(TAIL) ? summary.slice(LEAD.length, summary.length - TAIL.length) : '\0')
const classicVersion = (JSON.parse(readFileSync(path.join(CLASSIC_HOME, 'package.json'), 'utf8')) as { version: string }).version
const ownResource = await resourceIn(tooled)
check('in a workspace on its own TypeScript 7: typescript@6.x · diagnostics by the project\'s typescript@7.x, the words the health row prints', /typescript@6\.[^ ]+ · diagnostics by the project's typescript@7\.[^ ]+/.test(ownResource) && ownHealth.includes(evidenceOf(ownResource)), `${ownResource}; the summary in ${ADAPTER} takes projectCompilerEvidence from ${WORDS}, as ${HEALTH} does`)
const absentResource = await resourceIn(noExe)
check('where the project\'s executable is missing: the sentence the health row prints', /has no executable for/.test(absentResource) && absentHealth.includes(evidenceOf(absentResource)), `${absentResource}; the summary in ${ADAPTER} takes projectCompilerEvidence from ${WORDS}`)
const classicResource = await resourceIn(ws6)
check('in a workspace on TypeScript 6 it reads as on the candidate', classicResource === `${LEAD}typescript ${classicVersion} (project-local)${TAIL}`, classicResource)
const bareResource = await resourceIn(bare)
check('with no typescript in the workspace it reads as on the candidate', bareResource === `${LEAD}typescript ${classicVersion} (packaged)${TAIL}`, bareResource)

cleanup(scratch)
finish('prove-lsp-workspace-ts7')
