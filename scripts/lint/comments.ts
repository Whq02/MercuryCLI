#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { censusFiles, censusTree, commentRanges, withoutComments } from '../lib/commentCensus.ts'

const ROOT = join(import.meta.dir, '..', '..')
const STRIP = process.argv.includes('--strip')

function insideGit(): boolean {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function codeFiles(): { path: string; file: string }[] {
  const source = censusFiles(ROOT).map(file => ({ path: file, file }))
  if (!insideGit()) return source
  const tree = censusTree(ROOT)
  if (tree.unplaced.length > 0) {
    console.error(`❌ comments — ${tree.unplaced.length} tracked file(s) of a kind scripts/lib/hashComments.ts does not place:`)
    for (const path of tree.unplaced) console.error(`    ${path}`)
    process.exit(1)
  }
  return [...source, ...tree.read.map(placed => ({ path: placed.path, file: join(ROOT, placed.path) }))]
}

let comments = 0
const found: string[] = []
for (const { path, file } of codeFiles()) {
  const text = readFileSync(file, 'utf8')
  const ranges = commentRanges(path, text)
  if (ranges.length === 0) continue
  comments += ranges.length
  if (STRIP) {
    writeFileSync(file, withoutComments(path, text).out)
    continue
  }
  const shown = file.slice(ROOT.length + 1)
  for (const range of ranges) found.push(`${shown}:${text.slice(0, range.pos).split('\n').length}: ${text.slice(range.pos, range.end).split('\n')[0]!.slice(0, 100)}`)
}

if (STRIP) {
  console.log(`comments — ${comments} removed`)
} else if (comments > 0) {
  console.error(`❌ comments — ${comments} in the tree. Code carries no comments. Remove them: bun scripts/lint/comments.ts --strip`)
  for (const line of found) console.error(`    ${line}`)
  process.exit(1)
} else {
  console.log('✅ comments — none')
}
