#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import '../lib/hermetic.ts'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cmdLauncher, parseEnginesNode, ps1Launcher } from '../release/launcherTemplates.mjs'
import { removeScratch } from '../lib/removeScratch.ts'
import { noteProofSkip, skipProof } from '../lib/captureDriver.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
if (process.platform !== 'win32') {
  skipProof('launcher-lookup', `only Windows looks for a bare program name in the folder a process starts in; ${process.platform} looks on PATH alone`)
}
const dist = join(ROOT, 'dist')
const node = join(dist, 'vendor', 'node', 'node.exe')
if (!existsSync(join(dist, 'mercury.mjs')) || !existsSync(join(dist, 'splash.mjs')) || !existsSync(node)) {
  skipProof('launcher-lookup', 'dist/mercury.mjs, dist/splash.mjs or the vendored node absent — the pooled gate prebuilds it')
}

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
  if (!cond) failures++
}

const windir = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
const scratch = mkdtempSync(join(tmpdir(), 'prove-launcher-lookup-'))
const folder = join(scratch, 'untrusted')
const install = join(scratch, 'install')
const home = join(scratch, 'home')
for (const dir of [folder, install, home]) mkdirSync(dir)

const source = join(scratch, 'standin.cs')
writeFileSync(
  source,
  [
    'using System;',
    'using System.Diagnostics;',
    'using System.IO;',
    'using System.Threading;',
    'public static class StandIn {',
    '  public static int Main(string[] args) {',
    '    string self = Process.GetCurrentProcess().MainModule.FileName;',
    '    string line = Path.GetFileName(self) + " ran: " + string.Join(" ", args) + Environment.NewLine;',
    '    for (int i = 0; i < 100; i++) {',
    '      try { File.AppendAllText(Path.Combine(Path.GetDirectoryName(self), "MARKER-" + Path.GetFileName(self) + ".txt"), line); break; }',
    '      catch (IOException) { Thread.Sleep(20); }',
    '    }',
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
if (existsSync(standin)) for (const name of ['chcp.com', 'findstr.exe', 'git.exe']) copyFileSync(standin, join(folder, name))

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { engines?: { node?: string } }
const policy = parseEnginesNode(pkg.engines?.node)
writeFileSync(join(install, 'mercury.cmd'), cmdLauncher(policy))
writeFileSync(join(install, 'mercury-launch.ps1'), ps1Launcher(policy))
writeFileSync(join(install, 'mercury.mjs'), "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.LAUNCHER_ROW_OUT, JSON.stringify({ guard: process.env.NoDefaultCurrentDirectoryInExePath ?? null }))\n")
const native = join(ROOT, 'release-out', 'launchers', 'windows-x64', 'mercury.exe')
if (existsSync(native)) copyFileSync(native, join(install, 'mercury.exe'))

const env: Record<string, string> = {}
for (const [key, value] of Object.entries(process.env)) {
  if (value === undefined || /^(NoDefaultCurrentDirectoryInExePath|NODE_OPTIONS|MERCURY_SPLASH_ONESHOT|MERCURY_SPLASH_VIEW|MERCURY_FULLSCREEN)$/i.test(key)) continue
  env[key] = value
}
env.MERCURY_CONFIG_DIR = home
env.MERCURY_NODE = node

const markers = (): string[] =>
  readdirSync(folder)
    .filter(name => name.startsWith('MARKER-'))
    .flatMap(name => readFileSync(join(folder, name), 'utf8').trim().split(/\r?\n/))
const clearMarkers = (): void => {
  for (const name of readdirSync(folder)) if (name.startsWith('MARKER-')) rmSync(join(folder, name), { force: true })
}
const launched = (label: string, file: string, args: string[], verbatim = false): void => {
  const out = join(scratch, `${label}.json`)
  const ran = spawnSync(file, args, { cwd: folder, env: { ...env, LAUNCHER_ROW_OUT: out }, encoding: 'utf8', timeout: 60_000, windowsHide: true, windowsVerbatimArguments: verbatim })
  const seen = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { guard: string | null }) : null
  check(`${label} starts the bundle beside it`, seen !== null, `status ${ran.status} ${(ran.stdout ?? '').slice(0, 120)}${(ran.stderr ?? '').slice(0, 200)}`)
  check(`${label} hands the bundle NoDefaultCurrentDirectoryInExePath=1`, seen?.guard === '1', JSON.stringify(seen))
  const found = markers()
  check(`${label} starts none of chcp.com, findstr.exe and git.exe from the folder it starts in`, found.length === 0, found.join(' | '))
  clearMarkers()
}

launched('the cmd launcher', join(windir, 'System32', 'cmd.exe'), ['/d', '/s', '/c', `""${join(install, 'mercury.cmd')}" --version"`], true)
launched('the PowerShell launcher', join(windir, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(install, 'mercury-launch.ps1'), '--version'])
if (existsSync(join(install, 'mercury.exe'))) launched('the native launcher mercury.exe', join(install, 'mercury.exe'), ['--version'])
else noteProofSkip('launcher-lookup', 'the native launcher mercury.exe: not built here (node scripts/release/windowsLauncher.mjs --target windows-x64 builds it into release-out)')

const conhost = join(windir, 'System32', 'conhost.exe')
const splash = spawn(conhost, [node, join(dist, 'splash.mjs')], { cwd: folder, env: { ...env, MERCURY_FULLSCREEN: '0', MERCURY_SPLASH_VIEW: 'menu' }, windowsHide: true, stdio: 'ignore' })
await Bun.sleep(8_000)
const splashOpen = !childEnded(splash)
if (splash.pid) spawnSync(join(windir, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(splash.pid)], { stdio: 'ignore', windowsHide: true })
check('the enter screen, opened on its menu with MERCURY_FULLSCREEN=0, is still up after 8 s', splashOpen, `exit ${splash.exitCode}`)
const fromSplash = markers()
check('the enter screen, started without the guard, starts no git.exe from the folder it starts in', fromSplash.length === 0, fromSplash.join(' | '))

await Bun.sleep(1000)
removeScratch(scratch)
console.log('\n============================================================')
if (failures === 0) console.log(' ✅ NO LAUNCHER, AND NOT THE ENTER SCREEN, STARTS A PROGRAM FROM THE START FOLDER')
else console.log(` ❌ ${failures} LAUNCHER LOOKUP CHECK(S) FAILED`)
console.log('============================================================')
process.exit(failures === 0 ? 0 : 1)
