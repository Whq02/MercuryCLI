#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hashCandidate, hashComments } from '../lib/hashComments.ts'

const root = join(import.meta.dirname, '..', '..')
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
for (const path of files.split('\0')) {
  if (!path || !hashCandidate(path)) continue
  const file = join(root, path)
  if (!existsSync(file)) continue
  const text = readFileSync(file, 'utf8')
  for (const range of hashComments(path, text)) {
    console.error(`${path}:${text.slice(0, range.pos).split('\n').length}: ${text.slice(range.pos, range.end).split('\n')[0]!.slice(0, 100)}`)
    process.exitCode = 1
  }
}
