#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import '../lib/hermetic.ts'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { removeScratch } from '../lib/removeScratch.ts'
import { skipProof } from '../lib/captureDriver.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
if (process.platform !== 'win32') {
  skipProof('launch-lookup', `only Windows looks for a bare program name in the folder a process starts in; ${process.platform} looks on PATH alone`)
}
const bundle = join(ROOT, 'dist', 'mercury.mjs')
const node = join(ROOT, 'dist', 'vendor', 'node', 'node.exe')
if (!existsSync(bundle) || !existsSync(node)) {
  skipProof('launch-lookup', 'dist/mercury.mjs or its vendored node absent — the pooled gate prebuilds it')
}

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
  if (!cond) failures++
}

const windir = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
const scratch = mkdtempSync(join(tmpdir(), 'prove-launch-lookup-'))
const folder = join(scratch, 'untrusted')
const noProgramFiles = join(scratch, 'program-files')
const home = join(scratch, 'home')
mkdirSync(folder)
mkdirSync(noProgramFiles)
mkdirSync(home)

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
const planted = ['reg.exe', 'reg.com', 'powershell.exe']
if (existsSync(standin)) for (const name of planted) copyFileSync(standin, join(folder, name))

const preload = join(scratch, 'no-powershell-7.mjs')
writeFileSync(preload, `process.env.ProgramFiles = ${JSON.stringify(noProgramFiles)}\n`)
const env: Record<string, string> = {}
for (const [key, value] of Object.entries(process.env)) {
  if (value === undefined) continue
  if (/^(NoDefaultCurrentDirectoryInExePath|NODE_OPTIONS)$/i.test(key) || /(_API_KEY|_AUTH_TOKEN)$/i.test(key)) continue
  if (/^MERCURY_/i.test(key) && !/^MERCURY_(CREDENTIAL_STORE|DESKTOP_DRIVER)$/i.test(key)) continue
  env[key] = value
}
const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
env[pathKey] = (env[pathKey] ?? '')
  .split(delimiter)
  .filter(dir => dir && !existsSync(join(dir, 'pwsh.exe')))
  .join(delimiter)
env.MERCURY_CONFIG_DIR = home
env.MERCURY_DAEMON_DIR = join(scratch, 'daemon')
env.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`

const markers = (): string[] =>
  readdirSync(folder)
    .filter(name => name.startsWith('MARKER-'))
    .flatMap(name => readFileSync(join(folder, name), 'utf8').trim().split(/\r?\n/))
const clearMarkers = (): void => {
  for (const name of readdirSync(folder)) if (name.startsWith('MARKER-')) rmSync(join(folder, name), { force: true })
}

const headless = spawnSync(node, [bundle, 'run', 'hello'], { cwd: folder, env, encoding: 'utf8', timeout: 90_000, windowsHide: true })
check(
  'a headless run started in the folder ends on its own',
  headless.status !== null && `${headless.stdout ?? ''}${headless.stderr ?? ''}`.trim() !== '',
  `status ${headless.status} signal ${headless.signal}`,
)
const afterHeadless = markers()
check('a headless run starts none of reg.exe, reg.com and powershell.exe from the folder it starts in', afterHeadless.length === 0, afterHeadless.join(' | '))
clearMarkers()

const conhost = join(windir, 'System32', 'conhost.exe')
const interactive = spawn(conhost, [node, bundle], { cwd: folder, env, windowsHide: true, stdio: 'ignore' })
await Bun.sleep(15_000)
const stillOpen = !childEnded(interactive)
if (interactive.pid) spawnSync(join(windir, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(interactive.pid)], { stdio: 'ignore', windowsHide: true })
check('an interactive start in the folder is still on its first screen after 15 s', stillOpen, `exit ${interactive.exitCode}`)
const afterInteractive = markers()
check(
  'an interactive start, still before any trust is given, starts none of reg.exe, reg.com and powershell.exe from the folder it starts in',
  afterInteractive.length === 0,
  afterInteractive.join(' | '),
)

await Bun.sleep(1000)
removeScratch(scratch)
console.log('\n============================================================')
if (failures === 0) console.log(' ✅ NO PROGRAM IN THE START FOLDER RAN AT LAUNCH')
else console.log(` ❌ ${failures} START-FOLDER LOOKUP CHECK(S) FAILED`)
console.log('============================================================')
process.exit(failures === 0 ? 0 : 1)
