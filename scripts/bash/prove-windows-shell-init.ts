#!/usr/bin/env bun
import { mock } from 'bun:test'
import * as child from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep, win32 } from 'node:path'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const home = realpathSync(mkdtempSync(join(tmpdir(), 'shell-init-')))
const before = process.cwd()
const calls: string[] = []
const refuse = (file: string): never => {
  calls.push(file)
  throw new Error(`Windows shell init started ${file} synchronously`)
}
mock.module('node:child_process', () => ({ ...child, spawnSync: refuse, execFileSync: refuse, execSync: refuse }))

try {
  const roots = ['work', 'first git', 'second'].map(name => join(home, name))
  for (const root of roots) {
    for (const dir of ['bin', 'cmd']) mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, 'cmd', root === roots[2] ? 'git.cmd' : 'git.exe'), '')
    writeFileSync(join(root, 'bin', 'bash.exe'), '')
  }
  process.chdir(roots[0]!)
  const PATH = roots.map(root => `"${join(root, 'cmd')}"`).join(';')
  await withFrozenEnv({ HOME: home, USERPROFILE: home, MERCURY_CONFIG_DIR: home, MERCURY_WINDOWS_SHELL_ROAD: 'locate', PATH, PATHEXT: '.exe;.cmd' }, async () => {
    const { enableConfigs } = await import('../../src/platform/settings/config.ts')
    enableConfigs()
    const { armWindowsShellRoad } = await import('../../src/platform/shell/windowsShellRoad.ts')
    const { gitBashDiscovery } = await import('../../src/platform/files/windowsPaths.ts')
    armWindowsShellRoad()
    const { installedGitBashes } = gitBashDiscovery({ exists: path => existsSync(path.replaceAll('\\', sep)) })
    const choices = installedGitBashes().slice(0, 2)
    const expected = roots.slice(1).map(root => win32.join(root, 'bin', 'bash.exe'))
    const ok = calls.length === 0 && choices.join() === expected.join()
    console.log(`[${ok ? 'PASS' : 'FAIL'}] Windows shell init starts no synchronous process and keeps Git Bash PATH order outside the project: ${calls.join(', ') || 'no starts'}, ${choices.length} choices`)
    if (!ok) process.exitCode = 1
  })
} finally {
  process.chdir(before)
  rmSync(home, { recursive: true, force: true })
}
