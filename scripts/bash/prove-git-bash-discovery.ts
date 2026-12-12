#!/usr/bin/env bun
import { mock } from 'bun:test'
import * as childProcess from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const scratch = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'git-discovery-')))
const here = process.cwd()
const git = (folder: string): string => join(scratch, folder, 'cmd', 'git.exe')
const bash = (folder: string): string => win32.join(scratch, folder, 'bin', 'bash.exe')
const dirs = ['one', 'two', 'three']
const programs = new Set([...dirs.map(bash), bash('pin')])
const exists = fs.existsSync
const spawn = childProcess.spawnSync
let searches = 0
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${searches} searches, ${JSON.stringify(detail)}; see Git Bash discovery in src/platform/files/windowsPaths.ts`}`)
}

try {
  for (const dir of dirs) fs.mkdirSync(join(scratch, dir))
  mock.module('node:fs', () => ({ ...fs, existsSync: (path: fs.PathLike) => programs.has(String(path)) || exists(path) }))
  mock.module('node:child_process', () => ({
    ...childProcess,
    spawnSync(...args: Parameters<typeof spawn>) {
      if (args[0] !== 'where.exe' || args[1]?.[0] !== 'git') return spawn(...args)
      searches++
      return { status: 0, stdout: dirs.map(git).join('\r\n') + '\r\n' }
    },
  }))
  const { locateGitBash, installedGitBashes } = await import('../../src/platform/files/windowsPaths.ts')
  const at = (folder: string, path: string, pin = '') => {
    process.chdir(join(scratch, folder))
    return withFrozenEnv({ PATH: path, MERCURY_GIT_BASH_PATH: pin }, () => {
      const first = locateGitBash()
      return { first: 'path' in first ? first.path : null, installed: installedGitBashes().slice(0, 2) }
    })
  }
  const first = at('one', 'a')
  check('one Git search serves both the first choice and the installed alternatives, excluding the working folder', searches === 1 && first.first === bash('two') && first.installed.join() === [bash('two'), bash('three')].join(), first)
  const pinned = at('one', 'a', bash('pin'))
  check('a pin takes precedence without replacing the installed alternatives', searches === 1 && pinned.first === bash('pin') && pinned.installed.join() === first.installed.join(), pinned)
  const changedPath = at('one', 'b')
  check('a new PATH prompts one new search and the old pin no longer wins', searches === 2 && changedPath.first === bash('two'), changedPath)
  const moved = at('two', 'b')
  check('after changing folders the new working folder is excluded from both answers', searches === 3 && moved.first === bash('one') && moved.installed.join() === [bash('one'), bash('three')].join(), moved)
} finally {
  process.chdir(here)
  fs.rmSync(scratch, { recursive: true, force: true })
}
process.exitCode = failures === 0 ? 0 : 1
