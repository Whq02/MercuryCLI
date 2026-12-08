#!/usr/bin/env bun

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'

const REPO = resolve(import.meta.dir, '..', '..')
const SCRATCH = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'dist-build-inputs-')))

let failures = 0
const BUILD_INPUTS_HINT = 'change distBuildInputs (its stale flag and line) and NOT_A_BUILD_INPUT in scripts/lib/distProvenance.ts, or for §9 the order of distBuildInputs(ROOT), the bundle.stale refusal and the first spawnSync in scripts/engine-pass/prove-frames-identical.ts'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const shown = cond ? detail : `${detail}${detail ? ' — ' : ''}${BUILD_INPUTS_HINT}`
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown ? ` — ${shown}` : ''}`)
}
function section(title: string): void {
  console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
}
function write(rel: string, body: string): void {
  const full = join(SCRATCH, rel)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, body)
}
function g(args: string[], env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync('git', args, { cwd: SCRATCH, encoding: 'utf8', env }).trim()
}
function commitAll(message: string): void {
  g(['add', '-A'])
  g(['-c', 'user.email=keel@proof', '-c', 'user.name=keel', 'commit', '-q', '-m', message])
}
function contentTree(): string {
  const index = mkdtempSync(join(realpathSync(tmpdir()), 'dist-build-inputs-index-'))
  const env = { ...process.env, GIT_INDEX_FILE: join(index, 'index') }
  try {
    g(['read-tree', 'HEAD'], env)
    g(['add', '-A'], env)
    return g(['write-tree'], env)
  } finally {
    rmSync(index, { recursive: true, force: true })
  }
}
function build(): string {
  const tree = contentTree()
  write('dist/mercury.mjs', 'export {}\n')
  write('dist/manifest.json', JSON.stringify({ buildTree: tree }))
  return tree
}
function restore(): void {
  g(['checkout', '-q', '--', '.'])
  g(['clean', '-qfd', '--', 'src', 'scripts', 'docs', 'design-system'])
}

try {
  g(['init', '-q', '-b', 'main'])
  write('.gitignore', 'dist/\n')
  write('src/a.ts', 'export const a = 1\n')
  write('build.ts', "import { BUNDLE_ENTRIES } from './scripts/build/bundleEntries.ts'\nimport { nameChunks } from './scripts/build/cliChunks.ts'\nexport { BUNDLE_ENTRIES, nameChunks }\n")
  write('docs/GUIDE.md', 'guide\n')
  write('docs/releases/1.0.0.md', '# 1.0.0\n')
  write('docs/templates/source-README.md', 'template\n')
  write('docs/translations/README.de.md', 'liesmich\n')
  write('README.md', 'readme\n')
  write('NOTES.md', 'notes\n')
  write('scripts/ui/prove-screen.ts', 'export {}\n')
  write('scripts/ui/fixtures/screen/frame.txt', 'frame\n')
  write('scripts/vendor/pdfjs.ts', 'export {}\n')
  write('scripts/build/bundleEntries.ts', "export { SPLIT } from './splitPoints.ts'\nexport const BUNDLE_ENTRIES = []\n")
  write('scripts/build/splitPoints.ts', 'export const SPLIT = []\n')
  write('scripts/build/cliChunks.ts', 'export const nameChunks = 1\n')
  write('scripts/build/prove-entries.ts', 'export {}\n')
  write('design-system/live/grids/frame.grid.json', '{}\n')
  commitAll('base')

  section('§1 a bundle built from the checkout as it stands is its own')
  const built = build()
  const own = distBuildInputs(SCRATCH)
  check('not stale, and the line names the tree', !own.stale && own.line.includes(built.slice(0, 12)) && own.line.includes("this checkout's build"), own.line)

  section('§2 a proof, a stored frame, a translation and a root note changed after the build move no build input')
  write('scripts/ui/prove-screen.ts', 'export const moved = 1\n')
  write('scripts/ui/fixtures/screen/frame.txt', 'frame re-recorded\n')
  write('design-system/live/grids/frame.grid.json', '{"moved":1}\n')
  write('docs/translations/README.de.md', 'liesmich, korrigiert\n')
  write('NOTES.md', 'notes, corrected\n')
  const outside = distBuildInputs(SCRATCH)
  check('not stale: the bundle still paints this tree', !outside.stale, outside.line)
  check('the line counts the five changed paths and says they are no inputs', outside.line.includes('the 5 changed paths') && outside.line.includes("none of the build's inputs"), outside.line)
  restore()

  section('§2b the tree\'s ignore rules changed after the build move no build input: the build reads none of them')
  write('.gitignore', 'dist/\nnode_modules\n')
  write('src/.gitignore', 'scratch/\n')
  const ignores = distBuildInputs(SCRATCH)
  check('not stale: neither ignore file is an input of the bundle', !ignores.stale && ignores.line.includes('the 2 changed paths') && ignores.line.includes("none of the build's inputs"), ignores.line)
  write('src/a.ts', 'export const a = 3\n')
  const withSource = distBuildInputs(SCRATCH)
  check('stale again when a source file moves beside them, and only the source is named', withSource.stale && withSource.line.includes('1 build input changed since: src/a.ts') && !withSource.line.includes('.gitignore'), withSource.line)
  g(['checkout', '-q', '--', '.'])
  rmSync(join(SCRATCH, 'src/.gitignore'), { force: true })

  section('§2c a doc the bundle is built from is an input: a top-level page, the README, a release note, a template')
  for (const doc of ['docs/GUIDE.md', 'README.md', 'docs/releases/1.0.0.md', 'docs/templates/source-README.md']) {
    write(doc, 'corrected\n')
    const moved = distBuildInputs(SCRATCH)
    check(`stale on ${doc}, and the line names it`, moved.stale && moved.line.includes(`1 build input changed since: ${doc}`), `${moved.line} — NOT_A_BUILD_INPUT in scripts/lib/distProvenance.ts may exempt only what the build never reads; the pages are isPackedDocPage in src/integrations/skills/bundled/mercuryDocsPages.ts`)
    restore()
  }

  section('§3 a source file edited after the build makes the bundle another build')
  write('src/a.ts', 'export const a = 2\n')
  const edited = distBuildInputs(SCRATCH)
  check('stale, and the line names the file', edited.stale && edited.line.includes('1 build input changed since: src/a.ts'), edited.line)
  restore()

  section('§4 a new source file nobody added yet counts too')
  write('src/b.ts', 'export const b = 1\n')
  const untracked = distBuildInputs(SCRATCH)
  check('stale on an untracked source file', untracked.stale && untracked.line.includes('src/b.ts'), untracked.line)
  restore()

  section('§5 the build script, the vendor steps and every script module it imports are inputs')
  write('build.ts', 'export const moved = 1\n')
  const builder = distBuildInputs(SCRATCH)
  check('stale on build.ts', builder.stale && builder.line.includes('build.ts'), builder.line)
  restore()
  write('scripts/vendor/pdfjs.ts', 'export const moved = 1\n')
  const vendor = distBuildInputs(SCRATCH)
  check('stale on scripts/vendor (build.ts imports it)', vendor.stale && vendor.line.includes('scripts/vendor/pdfjs.ts'), vendor.line)
  restore()
  write('scripts/build/bundleEntries.ts', 'export const moved = 1\n')
  const entries = distBuildInputs(SCRATCH)
  check('stale on the list of bundle entries build.ts hands the bundler', entries.stale && entries.line.includes('scripts/build/bundleEntries.ts'), entries.line)
  restore()
  write('scripts/build/cliChunks.ts', 'export const nameChunks = 2\n')
  const rewriter = distBuildInputs(SCRATCH)
  check('stale on the chunk rewriter build.ts imports', rewriter.stale && rewriter.line.includes('scripts/build/cliChunks.ts'), rewriter.line)
  restore()
  write('scripts/build/splitPoints.ts', 'export const SPLIT = [1]\n')
  const through = distBuildInputs(SCRATCH)
  check('stale on a script module build.ts reaches through another', through.stale && through.line.includes('scripts/build/splitPoints.ts'), through.line)
  restore()
  write('scripts/build/prove-entries.ts', 'export const moved = 1\n')
  const beside = distBuildInputs(SCRATCH)
  check('not stale on a proof beside them that build.ts never imports', !beside.stale && beside.line.includes("none of the build's inputs"), beside.line)
  restore()

  section('§6 a commit after the build is judged like an edit')
  write('src/a.ts', 'export const a = 3\n')
  write('docs/translations/README.de.md', 'liesmich, wieder\n')
  commitAll('a source change and a translation')
  const committed = distBuildInputs(SCRATCH)
  check('stale: one input among the two changed paths', committed.stale && committed.line.includes('1 build input changed since: src/a.ts') && !committed.line.includes('uncommitted'), committed.line)

  section('§7 a bundle whose tree this repository does not hold cannot be called fresh')
  write('dist/manifest.json', JSON.stringify({ buildTree: 'a'.repeat(40) }))
  const foreign = distBuildInputs(SCRATCH)
  check('stale, with the reason', foreign.stale && foreign.line.includes('cannot compare'), foreign.line)

  section('§8 what cannot be judged is said, not failed')
  write('dist/manifest.json', '{}')
  const unstamped = distBuildInputs(SCRATCH)
  check('no buildTree: not stale, named', !unstamped.stale && unstamped.line.includes('no buildTree'), unstamped.line)
  rmSync(join(SCRATCH, 'dist', 'manifest.json'))
  const bare = distBuildInputs(SCRATCH)
  check('no manifest: not stale, named', !bare.stale && bare.line.includes('missing or unreadable'), bare.line)
  rmSync(join(SCRATCH, 'dist'), { recursive: true })
  const absent = distBuildInputs(SCRATCH)
  check('no bundle: not stale, named', !absent.stale && absent.line.includes('not built'), absent.line)

  section('§9 the frame identity proof asks before any writer runs')
  const identity = readFileSync(join(REPO, 'scripts/engine-pass/prove-frames-identical.ts'), 'utf8')
  const asked = identity.indexOf('distBuildInputs(ROOT)')
  const refused = identity.indexOf('if (bundle.stale)')
  const firstWriter = identity.indexOf('spawnSync(process.execPath')
  check('the reading, its refusal and the first writer stand in that order', asked >= 0 && refused >= 0 && firstWriter >= 0 && asked < refused && refused < firstWriter, `${asked} ${refused} ${firstWriter}`)
} finally {
  rmSync(SCRATCH, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '✅' : '❌'} prove-dist-build-inputs — ${failures === 0 ? 'all checks pass' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
