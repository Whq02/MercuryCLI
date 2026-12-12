#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { conflictId, gitConflicts, gitStatus, gitStatusAsync } from '../../src/platform/git-graph/observe.ts'
import { gitFixture } from './gitFixture.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const world = gitFixture('git-status-snapshot-')
const { root, git, put } = world
const trace = join(world.scratch, 'git.trace')
const env = { ...world.env, GIT_TRACE2_EVENT: trace.replaceAll('\\', '/') }
let failures = 0
function check(label: string, ok: boolean, detail: string): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label} — ${detail}`)
}

async function observed(label: string, read: () => unknown, expected: unknown, commands: string[]): Promise<void> {
  writeFileSync(trace, '')
  const value = await withFrozenEnv(env, read)
  const ran = readFileSync(trace, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)).filter(event => event.event === 'cmd_name').map(event => event.name as string)
  const body = JSON.stringify(value)
  const wanted = JSON.stringify(expected)
  check(`${label}: byte-for-byte result`, body === wanted, body === wanted ? `${Buffer.byteLength(body)} bytes` : `${body.slice(0, 420)} vs ${wanted.slice(0, 420)}`)
  const reads = ran.filter(name => ['rev-parse', 'status', 'show', 'cat-file'].includes(name))
  check(`${label}: ${commands.join(' + ')}`, reads.join() === commands.join(), `git ran ${ran.join(', ') || 'no recorded command'}`)
}

async function status(label: string, branch: string, paths: string[] = []): Promise<void> {
  const raw = git(['-c', 'status.relativePaths=true', 'status', '--porcelain=v2', '--branch', '--untracked-files=all'])
  const head = label === 'unborn' ? '(unborn)' : git(['rev-parse', 'HEAD']).trim()
  const hash = createHash('sha1').update(`${head}\n${raw}`)
  for (const file of paths) hash.update(`\n${file}\0`).update(readFileSync(join(root, file)))
  const files = paths.map(path => ({ path, staged: 'U', unstaged: 'U', kind: 'unmerged' }))
  const expected = { root, branch, upstream: null, ahead: 0, behind: 0, files, head, digest: hash.digest('hex').slice(0, 16), clean: paths.length === 0 }
  await observed(`${label} sync`, () => gitStatus(root), expected, ['status'])
  await observed(`${label} async`, () => gitStatusAsync(root), expected, ['status'])
}

try {
  await status('unborn', 'main')
  const paths = ['a file.txt', 'b.txt', 'c.txt']
  const commit = (label: string): void => {
    for (const path of paths) put(path, `${label} π\n${'z'.repeat(70_000)}\n`)
    git(['add', '--', ...paths])
    git(['commit', '--quiet', '-m', label])
  }
  commit('base')
  git(['switch', '--quiet', '--detach'])
  await status('detached', '(detached)')
  git(['switch', '--quiet', '-c', 'other'])
  commit('theirs')
  git(['switch', '--quiet', 'main'])
  commit('ours')
  try { git(['merge', '--no-edit', 'other']) } catch {}
  await status('merge', 'main', paths)
  const expected = paths.map(path => {
    const stage = (n: number): string[] => git(['show', `:${n}:${path}`]).split('\n').slice(0, 80)
    return { id: conflictId(path), path, base: stage(1), ours: stage(2), theirs: stage(3) }
  })
  await observed('three conflicts sharing three blobs', () => gitConflicts(root), expected, ['status', 'cat-file'])
  git(['add', '--', ...paths])
  await observed('after staging no previous conflicts remain', () => gitConflicts(root), [], ['status'])
} finally {
  world.dispose()
}
process.exitCode = failures === 0 ? 0 : 1
