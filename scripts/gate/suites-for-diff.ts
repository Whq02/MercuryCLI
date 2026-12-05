#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assetRowFor, GENERATED_ASSETS_MAP, generatedAssetsOwed, parseGeneratedAssetsMap, type GeneratedAssetRow } from '../../src/permissions/guards/generatedAssets.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { parseClassHeader } from '../verify/impactManifest.ts'
import { proofsReaching, type Road, type RoadHow } from '../verify/watchGraph.ts'

const argv = process.argv.slice(2)
const json = argv.includes('--json')
const [base, head, ...rest] = argv.filter(a => a !== '--json')
if (base === undefined || head === undefined || rest.length > 0 || base.startsWith('-') || head.startsWith('-')) {
  console.error('usage: bun scripts/gate/suites-for-diff.ts <base> <head> [--json]')
  process.exit(2)
}

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
const git = (args: string[]): string => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
const commitOf = (rev: string): string => {
  const out = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { cwd: ROOT, encoding: 'utf8' })
  if (out.status === 0) return out.stdout.trim()
  console.error(`suites-for-diff: ${rev} names no commit in ${ROOT}`)
  process.exit(2)
}
const from = commitOf(base)
const to = commitOf(head)
const changed = git(['diff', '-z', '--name-only', '--no-renames', '--no-relative', from, to]).split('\0').filter(Boolean)

const standing = git(['status', '--porcelain']) === '' && git(['rev-parse', 'HEAD^{tree}']) === git(['rev-parse', `${to}^{tree}`])
const tree = standing ? ROOT : mkdtempSync(join(tmpdir(), 'suites-for-diff-'))
if (!standing) {
  const env = { ...process.env, GIT_INDEX_FILE: join(tree, '.index') }
  const read = spawnSync('git', ['read-tree', to], { cwd: ROOT, env, encoding: 'utf8' })
  const written = read.status === 0 ? spawnSync('git', ['checkout-index', '--all', `--prefix=${tree}/`], { cwd: ROOT, env, encoding: 'utf8' }) : read
  if (written.status !== 0) {
    console.error(`suites-for-diff: the tree of ${to} could not be written into ${tree}: ${written.stderr.trim()}`)
    removeScratch(tree)
    process.exit(1)
  }
  rmSync(join(tree, '.index'))
}

type Stored = { assets: string[]; from: string; check: string }
type Named = { suite: string; class: string; proofs: Array<{ proof: string; road: Road }>; stored: Stored[]; folder: string[] }

const reach = proofsReaching(tree, changed)
const named = new Map<string, Named>()
const classOf = (suite: string): string => {
  const runner = join(tree, 'scripts', suite, 'run-all.sh')
  return existsSync(runner) ? parseClassHeader(readFileSync(runner, 'utf8')) : 'undeclared'
}
const entry = (suite: string): Named => {
  let row = named.get(suite)
  if (!row) {
    row = { suite, class: classOf(suite), proofs: [], stored: [], folder: [] }
    named.set(suite, row)
  }
  return row
}
const reached = new Set(reach.reached)
for (const s of reach.suites) if (s.proofs.length > 0) entry(s.suite).proofs.push(...s.proofs)

const fileAt = (path: string): string | null => {
  try {
    return readFileSync(join(tree, path), 'utf8')
  } catch {
    return null
  }
}
const mapText = fileAt(GENERATED_ASSETS_MAP)
const rows = mapText === null ? [] : parseGeneratedAssetsMap(mapText).rows
const owed = generatedAssetsOwed({
  rows,
  commitPaths: changed,
  contentOf: fileAt,
  previousContentOf: path => {
    const out = spawnSync('git', ['show', `${from}:${path}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
    return out.status === 0 ? out.stdout : null
  },
  readFile: fileAt,
  chainedVerifies: [],
})
const drawn = new Map<GeneratedAssetRow, string>()
for (const { row, touched } of owed) drawn.set(row, touched[0]!.path)
for (const path of changed) {
  const row = assetRowFor(path, rows)
  if (row && !drawn.has(row)) drawn.set(row, path)
}
const unchecked: Stored[] = []
for (const [row, source] of drawn) {
  const check = row.check ?? row.generator
  const script = check.split(/\s+/).find(word => /[\\/]/.test(word) && !word.startsWith('-')) ?? ''
  const stored = { assets: row.assets, from: source, check }
  const holders = reach.suites.filter(s => s.members.includes(script))
  if (holders.length === 0) unchecked.push(stored)
  for (const s of holders) entry(s.suite).stored.push(stored)
  reached.add(source)
}

for (const path of changed) {
  if (reached.has(path)) continue
  for (const s of reach.suites) if (path.startsWith(`scripts/${s.folder}/`)) entry(s.suite).folder.push(path)
}

const all = reach.suites.map(s => ({ suite: s.suite, class: classOf(s.suite) }))
const drives = all.filter(s => s.class === 'pty').length
const suites = [...named.values()].sort((a, b) => a.suite.localeCompare(b.suite))
const unreached = changed.filter(path => !reached.has(path) && !suites.some(s => s.folder.includes(path)))
const outside = suites.filter(s => s.class !== 'pty').length
if (!standing) removeScratch(tree)

if (json) {
  console.log(JSON.stringify({ base: from, head: to, changed, suites, unreached, unchecked, unread: reach.unread, of: { suites: all.length - drives, drives } }, null, 2))
  process.exit(0)
}

const WORD: Record<RoadHow, string> = { import: 'imports', lazy: 'imports lazily', run: 'runs', text: 'reads', walk: 'lists', product: 'runs the built product', bundle: 'bundles', runner: 'is run by', preload: 'preloads' }
const said = (road: Road): string => (road.length === 0 ? 'is changed' : road.map(step => (step.how === 'product' ? WORD.product : `${WORD[step.how]} ${step.file}`)).join(' › '))
console.log(`suites-for-diff ${base}..${head}: ${changed.length} changed path(s) reach ${outside} of ${all.length - drives} suites outside the drives and ${suites.length - outside} of ${drives} drive suites`)
for (const s of suites) {
  console.log(`\n${s.suite} (${s.class})`)
  for (const { proof, road } of s.proofs) console.log(`  ${proof} ${said(road)}`)
  for (const stored of s.stored) console.log(`  stored ${stored.assets.join(' ')} drawn from ${stored.from}, checked by ${stored.check}`)
  for (const path of s.folder) console.log(`  holds ${path}, which no proof's road reaches`)
}
for (const stored of unchecked) console.log(`\nstored ${stored.assets.join(' ')} drawn from ${stored.from}, checked by ${stored.check}, which no suite runs`)
if (unreached.length > 0) console.log(`\nreached by no suite: ${unreached.join(' ')}`)
if (reach.unread.length > 0) console.error(`suites-for-diff: ${reach.unread.length} file(s) the graph could not read: ${reach.unread.join(' · ')}`)
