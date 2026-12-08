#!/usr/bin/env bun
import { mkdtempSync, realpathSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

process.env.NODE_ENV = 'test'
let failures = 0
const check = (label: string, cond: boolean, detail = '', hint = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ' — ' + detail : ''}${!cond && hint ? ' — ' + hint : ''}`)
  if (!cond) failures++
}

console.log('§2 Glob, driven')
{
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'glob-sort-')))
  const now = Date.now()
  const stamp = (name: string, secondsAgo: number): void => {
    const p = join(dir, name)
    writeFileSync(p, name)
    const t = (now - secondsAgo * 1000) / 1000
    utimesSync(p, t, t)
  }
  stamp('old.txt', 3000)
  stamp('same-b.txt', 2000)
  stamp('new.txt', 1000)
  stamp('same-a.txt', 2000)
  const { glob } = await import('../../src/tools/glob/glob.ts')
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const answer = await glob('*.txt', dir, { limit: 100, offset: 0 }, new AbortController().signal, getEmptyToolPermissionContext())
  const names = answer.files.map(file => basename(file))
  check(
    'Glob answers newest first (the promise kept), and files modified at one moment in path order',
    names.join(',') === 'new.txt,same-a.txt,same-b.txt,old.txt',
    names.join(','),
    'newestFirst in src/tools/glob/glob.ts must order the listed files by modification time, newest first, and files of one moment by path',
  )
  rmSync(dir, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nprove-glob-sort-direction: all green' : `\nprove-glob-sort-direction: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
