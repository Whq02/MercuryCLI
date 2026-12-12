#!/usr/bin/env bun
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const scratch = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'git-discovery-')))
const here = process.cwd()
const git = (folder: string): string => join(scratch, folder, 'cmd', 'git.exe')
const bash = (folder: string): string => win32.join(scratch, folder, 'bin', 'bash.exe')
const dirs = ['one', 'two', 'three']
const programs = new Set([...dirs.map(bash), bash('pin')])
let searches = 0
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${searches} searches, ${JSON.stringify(detail)}; see Git Bash discovery in src/platform/files/windowsPaths.ts`}`)
}

try {
  for (const dir of dirs) fs.mkdirSync(join(scratch, dir))
  const { gitBashDiscovery } = await import('../../src/platform/files/windowsPaths.ts')
  const machine = {
    exists: (path: string) => programs.has(path),
    search: () => {
      searches++
      return dirs.map(git).join('\r\n') + '\r\n'
    },
  }
  const regular = gitBashDiscovery(machine)
  const at = (folder: string, path: string, pin = '') => {
    const { locateGitBash, installedGitBashes } = pin ? gitBashDiscovery(machine) : regular
    process.chdir(join(scratch, folder))
    return withFrozenEnv({ PATH: path, MERCURY_GIT_BASH_PATH: pin }, () => {
      const first = locateGitBash()
      return { first: 'path' in first ? first.path : null, installed: installedGitBashes() }
    })
  }
  const first = at('one', 'a')
  check('one Git search serves both the first choice and the installed alternatives, excluding the working folder', searches === 1 && first.first === bash('two') && first.installed.join() === [bash('two'), bash('three')].join(), first)
  const pinned = at('one', 'a', bash('pin'))
  check('a pin takes precedence without replacing the installed alternatives', searches === 2 && pinned.first === bash('pin') && pinned.installed.join() === first.installed.join(), pinned)
  const oldCount = searches
  const changedPath = at('one', 'b')
  check('a new PATH prompts one new search in the unpinned session', searches === oldCount + 1 && changedPath.first === bash('two'), changedPath)
  const moved = at('two', 'b')
  check('after changing folders the new working folder is excluded from both answers', searches === oldCount + 2 && moved.first === bash('one') && moved.installed.join() === [bash('one'), bash('three')].join(), moved)
  const { builtDist } = await import('../lib/builtProduct.ts')
  const pack = join(dirname(builtDist()), 'vendor', 'bash', `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`)
  const alias = join(scratch, 'pinned-bash')
  fs.symlinkSync(pack, alias, 'junction')
  const pin = join(alias, JSON.parse(fs.readFileSync(join(pack, '.vendor-manifest.json'), 'utf8')).binary)
  process.chdir(here)
  await withFrozenEnv({ ...process.env, HOME: scratch, USERPROFILE: scratch, MERCURY_CONFIG_DIR: scratch, MERCURY_WINDOWS_SHELL_ROAD: 'locate', MERCURY_GIT_BASH_PATH: pin }, async () => {
    const { enableConfigs } = await import('../../src/platform/settings/config.ts')
    enableConfigs()
    const { armWindowsShellRoad, hookBashShell } = await import('../../src/platform/shell/windowsShellRoad.ts')
    const { isPowerShellToolEnabled } = await import('../../src/tools/kit/shellTools.ts')
    armWindowsShellRoad()
    const beforeHook = await hookBashShell('echo ready')
    const beforeTools = isPowerShellToolEnabled()
    fs.rmSync(alias)
    const afterHook = await hookBashShell('echo ready')
    const afterTools = isPowerShellToolEnabled()
    check('a missing pin after startup cannot end the session from a hook or a tool-list read', beforeHook === afterHook && beforeTools === afterTools, { beforeHook, afterHook, beforeTools, afterTools })
  })
} finally {
  process.chdir(here)
  fs.rmSync(scratch, { recursive: true, force: true })
}
process.exitCode = failures === 0 ? 0 : 1
