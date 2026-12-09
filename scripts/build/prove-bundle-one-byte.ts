#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BUNDLE_FILES } from './bundleEntries.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const OUT = resolve(ROOT, process.env.MERCURY_BUILD_OUTDIR ?? 'dist')
const BUNDLE = resolve(OUT, BUNDLE_FILES.cli)
const UNSTAMPED: string[] = [BUNDLE_FILES.board, BUNDLE_FILES.guard, BUNDLE_FILES.engine]
const STAMP_BEFORE = [
  `// ${'═'.repeat(75)}`,
  '// Mercury VERSION — NOTICE',
  '// Apache License 2.0 — LICENSE.md',
  '// Third-party components and licence attributions: NOTICES.md ships in every',
  '// release archive; THIRD_PARTY_NOTICES.md is the source-tree inventory.',
  `// ${'═'.repeat(75)}`,
]
const SOURCE_BYTES_HOOK = [
  "import { writeSync } from 'node:fs'",
  "import { getHeapCodeStatistics } from 'node:v8'",
  "process.on('exit', () => writeSync(2, `\\nexternal_script_source_size=${getHeapCodeStatistics().external_script_source_size}\\n`))",
  '',
].join('\n')
const FIX =
  'settledCliSource in scripts/build/cliChunks.ts writes every character past ASCII as an escape before build.ts lands a bundled file, and build.ts refuses any file that still holds one; Node keeps a file with one such character at two bytes a character in every process that loads it'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? `${detail ? ` — ${detail}` : ''} — ${FIX}` : ''}`)
}

console.log('── every bundled module is pure ASCII, so Node holds its source at one byte per character ──')
check('dist/mercury.mjs present', existsSync(BUNDLE), 'run: bun run build.ts')
if (!existsSync(BUNDLE)) process.exit(1)

const bundled = Object.values(BUNDLE_FILES) as string[]
const files = readdirSync(OUT).filter((name) => (name.startsWith('chunk-') && name.endsWith('.mjs')) || bundled.includes(name)).sort()
const texts = new Map(files.map((name) => [name, readFileSync(resolve(OUT, name), 'utf8')]))
const wide = files.flatMap((name) => {
  const hits = texts.get(name)!.match(/[^\x00-\x7f]/g) ?? []
  return hits.length === 0 ? [] : [`${name}: ${hits.length} (${[...new Set(hits)].slice(0, 8).join('')})`]
})
check(
  `each of the ${files.length} bundled files (${BUNDLE_FILES.cli}, its chunks, ${UNSTAMPED.join(', ')}, ${BUNDLE_FILES.verifier}) holds only ASCII characters`,
  files.length > bundled.length && wide.length === 0,
  wide.slice(0, 8).join('; ') || `${files.length} file(s) found`,
)

const scratch = mkdtempSync(join(tmpdir(), 'one-byte-proof-'))
process.on('exit', () => removeScratch(scratch))
const home = join(scratch, 'home')
mkdirSync(home)
const hook = pathToFileURL(join(scratch, 'source-bytes.mjs')).href
writeFileSync(join(scratch, 'source-bytes.mjs'), SOURCE_BYTES_HOOK)
writeFileSync(join(scratch, 'empty.mjs'), '')
const node = nodeBinPath()
const env = { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, TERM: 'dumb', NO_COLOR: '1' }
function run(args: string[]): { rc: number | null; out: string; err: string; held: number } {
  const r = spawnSync(node, args, { cwd: scratch, env, encoding: 'utf8', timeout: 60_000 })
  const held = /external_script_source_size=(\d+)/.exec(r.stderr ?? '')
  return { rc: r.status, out: r.stdout ?? '', err: r.stderr ?? '', held: held ? Number(held[1]) : Number.NaN }
}

const version = /^Mercury (\S+)$/m.exec(run([BUNDLE, '--version']).out)?.[1]
check('the built CLI names its version', version !== undefined)
const normalised = (lines: string[]): string => lines.join('\n').replace(/[═=]{75}/g, '=').replace(/ [—-] /g, ' - ')
const stampBefore = normalised(STAMP_BEFORE.map((line) => line.replace('VERSION', version ?? '?')))
const drifted = files.filter((name) => !UNSTAMPED.includes(name)).filter((name) => {
  const lines = texts.get(name)!.split('\n')
  const from = lines[0]!.startsWith('#!') ? 1 : 0
  return normalised(lines.slice(from, from + STAMP_BEFORE.length)) !== stampBefore
})
check(
  `the NOTICE stamp on each of the ${files.length - UNSTAMPED.length} stamped files reads the words it read before, once its rules and dashes are normalised`,
  drifted.length === 0,
  drifted.slice(0, 5).join(', '),
)

const largest = files.filter((name) => name.startsWith('chunk-')).reduce((a, b) => (texts.get(a)!.length >= texts.get(b)!.length ? a : b))
const chars = texts.get(largest)!.length
const empty = run([`--import=${hook}`, join(scratch, 'empty.mjs')])
const help = run([`--import=${hook}`, BUNDLE, '--help'])
const held = help.held - empty.held
check('mercury --help runs and prints its usage', help.rc === 0 && /^mercury — an interactive session starts by default/m.test(help.out), help.err.slice(-300))
check(
  `mercury --help loads the largest chunk, ${largest} (${chars} characters): the run holds ${held} bytes of script source beyond an empty module`,
  held >= chars,
)
check(
  `that is under two bytes per character of the largest chunk alone, so V8 keeps it one byte per character (${(held / chars).toFixed(2)} bytes per character)`,
  held < 2 * chars,
)
const glyphs = [...new Set(help.out.match(/[^\x00-\x7f]/g) ?? [])]
check(
  `the help still prints its glyphs as characters (${glyphs.join(' ')}) and no \\uXXXX escape reaches the screen`,
  glyphs.length > 0 && !/\\u[0-9a-fA-F]{4}/.test(help.out),
  help.out.slice(0, 200),
)

if (failures === 0) {
  console.log('✅ bundle one-byte proof passes')
  process.exit(0)
}
console.log(`❌ bundle one-byte proof FAILED (${failures})`)
process.exit(1)
