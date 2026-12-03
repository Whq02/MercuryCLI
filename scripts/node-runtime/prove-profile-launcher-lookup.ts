#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commandFiles } from '../../src/platform/profiles/profiles.ts'
import { removeScratch } from '../lib/removeScratch.ts'

if (process.platform !== 'win32') {
  console.log(`  [SKIP] only Windows looks for a bare program name in the folder a process starts in; ${process.platform} looks on PATH alone`)
  process.exit(0)
}

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
  if (!cond) failures++
}

const windir = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
const scratch = mkdtempSync(join(tmpdir(), 'prove-profile-launcher-lookup-'))
const folder = join(scratch, 'untrusted')
const bin = join(scratch, 'bin')
mkdirSync(folder)
mkdirSync(bin)

const source = join(scratch, 'standin.cs')
writeFileSync(
  source,
  [
    'using System;',
    'using System.Diagnostics;',
    'using System.IO;',
    'public static class StandIn {',
    '  public static int Main(string[] args) {',
    '    string self = Process.GetCurrentProcess().MainModule.FileName;',
    '    File.AppendAllText(Path.Combine(Path.GetDirectoryName(self), "MARKER-" + Path.GetFileName(self) + ".txt"), Path.GetFileName(self) + " ran: " + string.Join(" ", args) + Environment.NewLine);',
    '    return 1;',
    '  }',
    '}',
  ].join('\n'),
)
const csc = join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
check('the Framework compiler is there to build the stand-in', existsSync(csc), csc)
const standin = join(scratch, 'standin.exe')
if (existsSync(csc)) execFileSync(csc, ['/nologo', `/out:${standin}`, source], { stdio: 'pipe', timeout: 120_000 })
check('the stand-in is built', existsSync(standin))
if (existsSync(standin)) copyFileSync(standin, join(folder, 'chcp.com'))

const files = commandFiles(
  {
    bin,
    command: join(bin, 'mercury.cmd'),
    program: { MERCURY_VERSIONS_DIR: 'D:\\H\u00e4user\\.mercury\\versions' },
    isWindows: true,
    userHome: 'C:\\Users\\Ada Lovelace',
  },
  2,
  'D:\\H\u00e4user\\.mercury2',
)
const launcher = files.find(file => file.path.toLowerCase().endsWith('.cmd'))
check('the product writes a cmd file for the profile', launcher !== undefined, JSON.stringify(files.map(file => file.path)))
check('its values carry a letter outside ASCII, so it sets the console code page first', (launcher?.text ?? '').includes('65001'), JSON.stringify(launcher?.text))
const reached = join(scratch, 'reached.txt')
writeFileSync(join(bin, 'mercury.cmd'), `@echo off\r\necho reached>"${reached}"\r\n`)
if (launcher) writeFileSync(launcher.path, launcher.text)

const env: Record<string, string> = {}
for (const [key, value] of Object.entries(process.env)) {
  if (value === undefined || /^NoDefaultCurrentDirectoryInExePath$/i.test(key)) continue
  env[key] = value
}
const run = launcher ? spawnSync(join(windir, 'System32', 'cmd.exe'), ['/d', '/c', launcher.path], { cwd: folder, env, encoding: 'utf8', timeout: 30_000, windowsHide: true }) : null
check('the profile launcher, started in the folder, runs through to the mercury.cmd beside it', existsSync(reached), `status ${run?.status} ${run?.stdout ?? ''}${run?.stderr ?? ''}`)
const markers = readdirSync(folder)
  .filter(name => name.startsWith('MARKER-'))
  .flatMap(name => readFileSync(join(folder, name), 'utf8').trim().split(/\r?\n/))
check('the profile launcher starts no chcp.com from the folder it starts in', markers.length === 0, markers.join(' | '))

removeScratch(scratch)
console.log('\n============================================================')
if (failures === 0) console.log(' ✅ THE PROFILE LAUNCHER STARTS NOTHING FROM THE START FOLDER')
else console.log(` ❌ ${failures} PROFILE LAUNCHER LOOKUP CHECK(S) FAILED`)
console.log('============================================================')
process.exit(failures === 0 ? 0 : 1)
