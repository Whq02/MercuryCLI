#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { builtDist } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const { languageByName, loadGrammarEngine, parsePolyglot } = await import('../../src/platform/grammars/grammarFacility.ts')

const CHANNELS = ['log', 'warn', 'error'] as const
const SOURCES: Record<string, string> = { typescript: 'const a: number = 1\n', python: 'a = 1\n', go: 'package p\n', rust: 'fn f() {}\n' }
const packed = (name: string): string => `${languageByName(name)!.wasm}.zst`

async function probe(scenario: string): Promise<void> {
  const direct = { log: console.log, warn: console.warn, error: console.error }
  const engine = await loadGrammarEngine()
  if (engine.state !== 'ok') throw new Error(engine.note)
  const parse = async (name: string): Promise<string> => {
    const parsed = await parsePolyglot(engine, languageByName(name)!, SOURCES[name]!)
    if ('state' in parsed) return parsed.note
    const root = parsed.tree.rootNode.type
    parsed.tree.delete()
    return root
  }
  const facts: Record<string, unknown> = {}
  if (scenario === 'distinct') {
    facts.parsed = await Promise.all(['typescript', 'python', 'go'].map(parse))
  } else if (scenario === 'same') {
    const typescript = languageByName('typescript')!
    const [first, ...rest] = await Promise.all([engine.loadLanguage(typescript), engine.loadLanguage(typescript), engine.loadLanguage(typescript)])
    facts.shared = rest.every(loaded => loaded === first)
    facts.kept = await engine.loadLanguage(typescript) === first
    facts.parsed = [await parse('typescript')]
  } else {
    facts.parsed = await Promise.all(['typescript', 'go', 'rust', 'go'].map(parse))
    for (const name of ['go', 'rust']) copyFileSync(join(process.env.GRAMMAR_PACK!, packed(name)), join(engine.dir, packed(name)))
    facts.retried = await Promise.all(['go', 'rust'].map(parse))
  }
  facts.direct = CHANNELS.filter(channel => console[channel] === direct[channel])
  process.stdout.write(`facts ${JSON.stringify(facts)}\n`)
  for (const channel of CHANNELS) console[channel](`${channel} delivered after the loads`)
}

if (process.argv[2] === 'probe') {
  await probe(process.argv[3] ?? '')
  process.exit(0)
}

const FIX = 'withLibraryChannelsRouted in src/platform/grammars/grammarFacility.ts counts the loads that route console.log, console.warn and console.error and gives the three back when the last one ends, and loadLanguage shares one load in flight per grammar and forgets a failed one'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'grammar-console-')))
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1400)} — ${FIX}`}`)
}

const pack = join(dirname(builtDist()), 'vendor', 'treesitter')

function probed(scenario: string, dir: string) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'probe', scenario], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, MERCURY_TREESITTER_VENDOR_DIR: dir, GRAMMAR_PACK: pack } })
  const line = child.stdout.split('\n').find(row => row.startsWith('facts '))
  const facts = (line ? JSON.parse(line.slice(6)) : {}) as { parsed?: string[]; retried?: string[]; direct?: string[]; shared?: boolean; kept?: boolean }
  const delivered = child.stdout.includes('log delivered after the loads') && child.stderr.includes('warn delivered after the loads') && child.stderr.includes('error delivered after the loads')
  return { facts, delivered, whole: JSON.stringify(facts.direct) === JSON.stringify(CHANNELS), said: `exit ${child.status}\n${child.stdout}\n${child.stderr}` }
}

function loads(): void {
  check('the shipped grammar pack holds the grammars packed', Object.keys(SOURCES).every(name => existsSync(join(pack, packed(name))) && !existsSync(join(pack, languageByName(name)!.wasm))), readdirSync(pack))
  const distinct = probed('distinct', pack)
  check('three grammars loaded at once from the shipped pack all parse', JSON.stringify(distinct.facts.parsed) === JSON.stringify(['program', 'module', 'source_file']), distinct.said)
  check('after three grammars load at once, console.log, console.warn and console.error are the functions they were', distinct.whole, distinct.said)
  check('a line written through each of the three after those loads arrives', distinct.delivered, distinct.said)
  const same = probed('same', pack)
  check('three loads of one grammar at once share one load, and a later load gets the same grammar', same.facts.shared === true && same.facts.kept === true && JSON.stringify(same.facts.parsed) === JSON.stringify(['program']), same.said)
  check('after one grammar is loaded three times at once, the three console functions are the ones they were and their lines arrive', same.whole && same.delivered, same.said)
  const broken = join(scratch, 'pack')
  cpSync(pack, broken, { recursive: true })
  writeFileSync(join(broken, packed('go')), readFileSync(join(pack, packed('go'))).subarray(0, 64))
  writeFileSync(join(broken, packed('rust')), zstdCompressSync(Buffer.from('not a grammar')))
  const failed = probed('failed', broken)
  const [good, ...bad] = failed.facts.parsed ?? []
  check('a cut-off grammar and one that is not a grammar fail beside a good one that loads', good === 'program' && bad.length === 3 && bad.every(note => note.includes('failed to load')), failed.said)
  check('after loads that fail beside one that succeeds, the three console functions are the ones they were and their lines arrive', failed.whole && failed.delivered, failed.said)
  check('a grammar that failed is loaded again once its file is whole', JSON.stringify(failed.facts.retried) === JSON.stringify(['source_file', 'source_file']), failed.said)
}

async function built(): Promise<void> {
  const project = join(scratch, 'project')
  mkdirSync(project)
  const watch = join(scratch, 'watch.mjs')
  const seen = join(scratch, 'seen')
  writeFileSync(watch, [
    "import { writeFileSync } from 'node:fs'",
    "if ((process.argv[1] ?? '').endsWith('mercury.mjs')) {",
    "  const channels = ['log', 'warn', 'error']",
    '  const direct = channels.map(channel => console[channel])',
    "  const note = () => writeFileSync(`${process.env.GRAMMAR_CONSOLE_SEEN}.${process.pid}`, JSON.stringify({ direct: channels.filter((channel, at) => console[channel] === direct[at]), routed: channels.filter(channel => String(console[channel]).includes('tree-sitter loader')) }))",
    '  setInterval(note, 20).unref()',
    "  process.on('exit', note)",
    '}',
    '',
  ].join('\n'))
  const files: Record<string, string> = {
    'one.ts': 'export function one(): number {\n  const a = 1\n  const b = 2\n  return a + b\n}\n',
    'two.ts': 'export function two(): number {\n  const a = 2\n  const b = 3\n  return a + b\n}\n',
    'three.py': 'def three():\n    a = 1\n    b = 2\n    return a + b\n',
    'four.go': 'package p\n\nfunc Four() int {\n\ta := 1\n\tb := 2\n\treturn a + b\n}\n',
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text)
  const outline = (name: string): ToolCall => ({ name: 'Read', input: { file_path: join(project, name), outline: true } })
  const [answers] = await toolVerdicts([{ calls: Object.keys(files).map(outline) }], { cwd: project, argv: ['--sovereign'], env: { NODE_OPTIONS: `--import=${pathToFileURL(watch).href}`, GRAMMAR_CONSOLE_SEEN: seen } })
  const said = (answers ?? []).map(answer => answer.said)
  check('the built CLI outlines four files of three languages in one turn', said.length === 4 && said.every(text => text.includes('elided body')), said)
  const notes = readdirSync(scratch).filter(name => name.startsWith('seen.')).map(name => JSON.parse(readFileSync(join(scratch, name), 'utf8')) as { direct: string[]; routed: string[] })
  check('after that turn the built CLI still holds its own console.log, console.warn and console.error', notes.length > 0 && notes.every(note => note.routed.length === 0 && JSON.stringify(note.direct) === JSON.stringify(CHANNELS)), notes)
}

try {
  loads()
  await built()
} finally {
  removeScratch(scratch)
}
console.log(`overlapping grammar loads give the console back: ${failures} failed`)
process.exit(failures ? 1 : 0)
