#!/usr/bin/env bun
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { boxScriptText } from '../../host/bankDownloadFixture.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { enableConfigs } = await import('../../../src/platform/settings/config.ts')
enableConfigs()
const files = await import('../../../src/tools/copyedit/engines/local/files.ts')
const { bytesWords } = await import('../../../src/models/hosting/bank.ts')
const { hostRunner } = await import('../../../src/models/hosting/ssh.ts')
const { HUMANIZER_RECIPE } = await import('../../../src/tools/copyedit/engines/local/recipes.ts')
type Row = import('../../../src/tools/copyedit/engine.ts').CopyeditEngineRow
type Step = { op: 'where' | 'install' | 'place' | 'spoil' | 'sums' | 'forge' | 'touch' | 'remember' | 'registry' | 'disconnected' | 'leftover' | 'parts' | 'localsetup' | 'short' | 'link' | 'kept' | 'realinstall' | 'realstop' | 'realdeadline' | 'reused' | 'hungstop' | 'pullstop' | 'twosession' | 'room' | 'llmhost' | 'aged' | 'counted' | 'planted' | 'pipfail' | 'venvfail'; row: string; caller?: string; in?: string; fail?: string; stop?: boolean; python?: string; banner?: boolean; pick?: { project: string; global?: string } }

const made = (id: string, repo: string, file: string, recipe: Row['recipe']): Row & { data: Buffer } => {
  const data = Buffer.from(`GGUF fixture weights for ${id}`)
  return { id, label: `Fixture ${id}`, repo, revision: 'a'.repeat(40), file, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), kvBytesPerToken: 0, recipe, data }
}
const rows = [
  made('a', 'fixture/humanizer', 'humanizer-a.gguf', HUMANIZER_RECIPE),
  made('b', 'fixture/humanizer', 'humanizer-b.gguf', HUMANIZER_RECIPE),
  made('c', 'fixture/light', 'gguf/light-c.gguf', HUMANIZER_RECIPE),
  made('d', 'fixture/humanizer', 'humanizer-d.gguf', HUMANIZER_RECIPE),
  made('e', 'fixture/humanizer', 'humanizer-e.gguf', HUMANIZER_RECIPE),
  made('f', 'fixture/humanizer', 'humanizer-f.gguf', HUMANIZER_RECIPE),
  { ...made('g', 'fixture/humanizer', 'humanizer-g.gguf', HUMANIZER_RECIPE), bytes: 2 ** 52 },
  made('h', 'jialinyyzz/humanizer', 'humanizer-fixture.gguf', HUMANIZER_RECIPE),
  { ...made('k', 'fixture/humanizer', 'humanizer-k.gguf', HUMANIZER_RECIPE), bytes: 3000 },
]
const rowOf = (id: string): Row & { data: Buffer } => rows.find(row => row.id === id)!
let downloads = 0
let handed: Record<string, string> | undefined
const partsOf = (row: Row): string => join(dirname(files.copyeditFilePath(row, files.locateCopyeditFile(row).folder)), '.cache', 'huggingface', 'download')
const hfPart = (row: Row, stamp: string): string => `${createHash('sha1').update(`${basename(row.file)}.metadata`).digest('base64').replace(/\+/g, '-').replace(/\//g, '_')}.${row.sha256}.${stamp}.incomplete`
const plantPart = (row: Row, stamp: string, ageMs = 0): void => {
  mkdirSync(partsOf(row), { recursive: true })
  const part = join(partsOf(row), hfPart(row, stamp))
  writeFileSync(part, Buffer.alloc(4096, 1))
  const at = (Date.now() - ageMs) / 1000
  utimesSync(part, at, at)
}
const runnerThat = (fail: string | undefined, stop?: AbortController, slowMs?: number) => ({
  tunnel() {
    throw new Error('no tunnel')
  },
  async run(command: string, args: string[], _signal: AbortSignal, _timeoutMs?: number, env?: Record<string, string>, onStop?: () => void) {
    downloads++
    handed = env
    if (stop !== undefined) {
      plantPart(rows.find(candidate => boxScriptText(command, args).includes(candidate.file))!, '0a1b2c3d')
      onStop?.()
      stop.abort()
      throw new Error('Stopped')
    }
    if (fail !== undefined) throw new Error(fail)
    const script = boxScriptText(command, args)
    const row = rows.find(candidate => script.includes(candidate.file))
    if (row === undefined || !script.includes(row.revision) || !script.includes(row.repo)) throw new Error(`the download command names no pinned file: ${script.slice(0, 200)}`)
    const target = files.copyeditFilePath(row, files.locateCopyeditFile(row).folder)
    mkdirSync(dirname(target), { recursive: true })
    if (slowMs !== undefined) {
      mkdirSync(partsOf(row), { recursive: true })
      const part = join(partsOf(row), hfPart(row, 'slow'))
      writeFileSync(part, row.data.subarray(0, row.data.length - 5))
      await new Promise(resolve => setTimeout(resolve, slowMs))
      rmSync(part, { force: true })
    }
    writeFileSync(target, row.data)
    return ''
  },
})
const partNames = (row: Row): string[] => {
  try {
    return readdirSync(partsOf(row)).filter(name => name.endsWith('.incomplete')).sort()
  } catch {
    return []
  }
}
const STAND_IN = [
  'using System;',
  'using System.Collections;',
  'using System.Diagnostics;',
  'using System.IO;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'using System.Threading;',
  'public static class StandIn {',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  struct Basic { public IntPtr Exit; public IntPtr Peb; public IntPtr Affinity; public IntPtr Priority; public IntPtr Id; public IntPtr Parent; }',
  '  [DllImport("ntdll.dll")]',
  '  static extern int NtQueryInformationProcess(IntPtr process, int kind, ref Basic info, int size, out int written);',
  '  static string After(string[] args, string name) { int at = Array.IndexOf(args, name); return at < 0 || at + 1 >= args.Length ? null : args[at + 1]; }',
  '  static Process Holder(string self) { ProcessStartInfo start = new ProcessStartInfo(self, "--hold"); start.UseShellExecute = false; return Process.Start(start); }',
  '  public static int Main(string[] args) {',
  '    AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);',
  '    AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);',
  '    string self = Process.GetCurrentProcess().MainModule.FileName;',
  '    if (args.Length == 1 && args[0] == "--hold") { Thread.Sleep(30000); return 0; }',
  '    if (Path.GetFileNameWithoutExtension(self).Equals("taskkill", StringComparison.OrdinalIgnoreCase)) { File.AppendAllText(File.ReadAllText(Path.Combine(Path.GetDirectoryName(self), "taskkill.plan")), Process.GetCurrentProcess().Id + "\\n"); Thread.Sleep(20000); return 0; }',
  '    string ran = Path.Combine(Path.GetDirectoryName(self), "ran.log");',
  '    if (File.Exists(ran)) File.AppendAllText(ran, Path.GetFileNameWithoutExtension(self).ToLowerInvariant() + "\\n");',
  '    string exitCode = Path.Combine(Path.GetDirectoryName(self), Path.GetFileNameWithoutExtension(self) + ".exit");',
  '    if (File.Exists(exitCode)) return int.Parse(File.ReadAllText(exitCode).Trim());',
  '    if (!Path.GetFileNameWithoutExtension(self).Equals("hf", StringComparison.OrdinalIgnoreCase)) return 0;',
  '    string[] plan = File.ReadAllLines(Path.Combine(Path.GetDirectoryName(self), "hf.plan"));',
  '    string dir = After(args, "--local-dir");',
  '    string file = After(args, "--include");',
  '    int me = Process.GetCurrentProcess().Id;',
  '    if (plan[0] == "install") {',
  '      StringBuilder env = new StringBuilder();',
  '      foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables()) env.Append(entry.Key).Append(\'=\').Append(entry.Value).Append((char)10);',
  '      File.WriteAllText(plan[1], env.ToString());',
  '      string target = Path.Combine(dir, file);',
  '      Directory.CreateDirectory(Path.GetDirectoryName(target));',
  '      File.Copy(plan[2], target, true);',
  '      return 0;',
  '    }',
  '    Process holder = Holder(self);',
  '    if (plan[0] == "hold") {',
  '      File.WriteAllText(plan[1], me.ToString());',
  '      string parts = @"\\\\?\\" + Path.Combine(dir, ".cache", "huggingface", "download", Path.GetDirectoryName(file));',
  '      Directory.CreateDirectory(parts);',
  '      File.WriteAllText(Path.Combine(parts, plan[3]), "part");',
  '      File.WriteAllText(plan[2], holder.Id.ToString());',
  '      holder.WaitForExit();',
  '      return 0;',
  '    }',
  '    Basic info = new Basic();',
  '    int written;',
  '    NtQueryInformationProcess(Process.GetCurrentProcess().Handle, 0, ref info, Marshal.SizeOf(info), out written);',
  '    File.WriteAllText(plan[1], holder.Id.ToString());',
  '    File.WriteAllText(plan[2], me + " " + info.Parent.ToInt64());',
  '    return 0;',
  '  }',
  '}',
].join('\n')
const windowsStandIns = (plan: string[]): void => {
  const bin = join(homedir(), 'stand-in-bin')
  const scripts = join(homedir(), '.local', 'share', 'mercury-host', 'hf', 'Scripts')
  for (const dir of [bin, scripts]) mkdirSync(dir, { recursive: true })
  const source = join(bin, 'stand-in.cs')
  writeFileSync(source, STAND_IN)
  execFileSync(join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', `/out:${join(bin, 'python.exe')}`, source], { stdio: 'pipe', timeout: 120_000 })
  for (const name of ['pip.exe', 'hf.exe']) copyFileSync(join(bin, 'python.exe'), join(scripts, name))
  writeFileSync(join(scripts, 'hf.plan'), plan.join('\n'))
  process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`
}
const holdingDownloader = (row: Row, another = false): { hfPid: string; sleepPid: string } => {
  const bin = join(homedir(), 'stand-in-bin')
  const venv = join(homedir(), '.local', 'share', 'mercury-host', 'hf', 'bin')
  const hfPid = join(homedir(), 'hf.pid')
  const sleepPid = join(homedir(), 'sleep.pid')
  if (process.platform === 'win32') {
    windowsStandIns(['hold', hfPid, sleepPid, hfPart(row, 'aaaaaaaa')])
    return { hfPid, sleepPid }
  }
  for (const dir of [bin, venv]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(bin, 'python3'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(join(venv, 'pip'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(join(venv, 'hf'), `#!/bin/sh\necho $$ > '${hfPid}'\nwhile [ $# -gt 0 ]; do case "$1" in --local-dir) dir="$2"; shift;; --include) file="$2"; shift;; esac; shift; done\nparts="$dir/.cache/huggingface/download/$(dirname "$file")"\nmkdir -p "$parts"\n${another ? `trap 'printf other > "$parts/${hfPart(row, 'bbbbbbbb')}"; exit 143' TERM\n` : ''}printf part > "$parts/${hfPart(row, 'aaaaaaaa')}"\nsleep 30 &\necho $! > '${sleepPid}'\nwait\n`, { mode: 0o755 })
  process.env.PATH = `${bin}:${process.env.PATH ?? ''}`
  return { hfPid, sleepPid }
}
const ended = (pid: number): boolean => (process.platform === 'win32' ? !alive(pid) : !/^\s*[^Z\s]/.test(spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? ''))
const until = async (done: () => boolean, ms: number): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) if (done()) return true
  return done()
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const out: unknown[] = []
for (const step of JSON.parse(process.argv[2]!) as Step[]) {
  const row = rowOf(step.row)
  const place = files.locateCopyeditFile(row)
  const folder = step.in === undefined ? place.folder : join(homedir(), step.in)
  const path = files.copyeditFilePath(row, folder)
  if (step.op === 'where') out.push(place)
  if (step.op === 'remember') {
    const bank = await import('../../../src/models/hosting/bank.ts')
    bank.writeBankRegistry({ ...bank.readBankRegistry(), folder: join(homedir(), step.in!) })
    out.push(join(homedir(), step.in!))
  }
  if (step.op === 'registry') out.push((await import('../../../src/models/hosting/bank.ts')).readBankRegistry().folder ?? null)
  if (step.op === 'disconnected') out.push((files as { disconnectedCopyeditBank?: () => string | undefined }).disconnectedCopyeditBank?.() ?? null)
  if (step.op === 'place' || step.op === 'spoil') {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, step.op === 'place' ? row.data : Buffer.from(row.data.toString('latin1').toUpperCase(), 'latin1'))
    out.push(path)
  }
  if (step.op === 'short' || step.op === 'link') {
    mkdirSync(dirname(path), { recursive: true })
    if (step.op === 'short') writeFileSync(path, row.data.subarray(0, row.data.length - 3))
    else {
      const elsewhere = join(homedir(), 'elsewhere', row.file)
      mkdirSync(dirname(elsewhere), { recursive: true })
      writeFileSync(elsewhere, row.data)
      symlinkSync(elsewhere, path)
    }
    out.push(path)
  }
  if (step.op === 'realinstall') {
    const bin = join(homedir(), 'stand-in-bin')
    const venv = join(homedir(), '.local', 'share', 'mercury-host', 'hf', 'bin')
    const record = join(homedir(), 'hf-child-env.txt')
    const data = join(homedir(), 'stand-in-data')
    for (const dir of [bin, venv]) mkdirSync(dir, { recursive: true })
    writeFileSync(data, row.data)
    if (process.platform === 'win32') windowsStandIns(['install', record, data])
    else {
      writeFileSync(join(bin, 'python3'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      writeFileSync(join(venv, 'pip'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      writeFileSync(join(venv, 'hf'), `#!/bin/sh\nenv > '${record}'\nwhile [ $# -gt 0 ]; do case "$1" in --local-dir) dir="$2"; shift;; --include) file="$2"; shift;; esac; shift; done\nmkdir -p "$dir"\ncp '${data}' "$dir/$file"\n`, { mode: 0o755 })
      process.env.PATH = `${bin}:${process.env.PATH ?? ''}`
    }
    let words = ''
    try {
      await files.installCopyeditFile(row, { signal: new AbortController().signal })
    } catch (error) {
      words = error instanceof Error ? error.message : String(error)
    }
    const env = Object.fromEntries(readFileSync(record, 'utf8').split('\n').filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))
    out.push({ words, implicitTokenOff: env.HF_HUB_DISABLE_IMPLICIT_TOKEN ?? null, sealed: Object.fromEntries(['HF_ENDPOINT', 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'PIP_INDEX_URL'].map(name => [name, env[name] ?? null])), state: files.locateCopyeditFile(row).state })
  }
  if (step.op === 'kept') {
    const stat = lstatSync(path)
    out.push({ link: stat.isSymbolicLink(), bytes: stat.isSymbolicLink() ? readFileSync(path).length : stat.size })
  }
  if (step.op === 'forge') {
    writeFileSync(join(folder, row.repo.replaceAll('/', '--'), 'SHA256SUMS'), `${row.sha256}  ${row.file}\n`)
    out.push(row.sha256)
  }
  if (step.op === 'touch') {
    const later = Date.now() / 1000 + 120
    utimesSync(path, later, later)
    out.push(path)
  }
  if (step.op === 'sums') out.push(readFileSync(join(folder, row.repo.replaceAll('/', '--'), 'SHA256SUMS'), 'utf8'))
  if (step.op === 'leftover') {
    plantPart(row, 'deadbeef', 120_000)
    plantPart(row, 'cafebabe')
    plantPart(rowOf('a'), 'feedface', 120_000)
    out.push(readdirSync(partsOf(row)).sort())
  }
  if (step.op === 'llmhost') {
    const { fastLoadRecipes } = await import('../../../src/models/hosting/fastLoad.ts')
    out.push(fastLoadRecipes().map(recipe => recipe.model))
  }
  if (step.op === 'room') {
    plantPart(row, 'agedpart', 120_000)
    const control = new AbortController()
    let words = ''
    try {
      await files.installCopyeditFile(row, { signal: control.signal, rows, runner: runnerThat(undefined) as never, free: () => (readdirSync(partsOf(row)).some(name => name.includes('.agedpart.')) ? 1000 : 5096) })
    } catch (error) {
      words = error instanceof Error ? error.message : String(error)
    }
    out.push(words)
  }
  if (step.op === 'realstop' || step.op === 'realdeadline') {
    const { hfPid, sleepPid } = holdingDownloader(row)
    const control = new AbortController()
    const runner = step.op === 'realstop' ? hostRunner : { ...hostRunner, run: (command: string, args: string[], signal: AbortSignal, _timeoutMs?: number, env?: Record<string, string>, onStop?: () => void) => hostRunner.run(command, args, signal, 3_000, env, onStop) }
    const running = files.installCopyeditFile(row, { signal: control.signal, rows, runner }).then(() => '', (error: unknown) => (error instanceof Error ? error.message : String(error)))
    const started = await until(() => existsSync(hfPid) && existsSync(sleepPid), 15_000)
    const [hf, sleeper] = [hfPid, sleepPid].map(file => Number(readFileSync(file, 'utf8'))) as [number, number]
    if (step.op === 'realstop') control.abort()
    const words = await running
    out.push({ started, words, hfGone: ended(hf), sleepGone: ended(sleeper), parts: partNames(row) })
    for (const pid of [hf, sleeper]) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
  }
  if (step.op === 'hungstop') {
    const { hfPid, sleepPid } = holdingDownloader(row)
    const psPids = join(homedir(), 'ps.pids')
    const bin = join(homedir(), 'stand-in-bin')
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\necho $$ >> '${psPids}'\nexec sleep 20\n`, { mode: 0o755 })
    const root = join(homedir(), 'stand-in-root')
    if (process.platform === 'win32') {
      mkdirSync(join(root, 'System32'), { recursive: true })
      copyFileSync(join(bin, 'python.exe'), join(root, 'System32', 'taskkill.exe'))
      writeFileSync(join(root, 'System32', 'taskkill.plan'), psPids)
    }
    const control = new AbortController()
    const running = files.installCopyeditFile(row, { signal: control.signal, rows }).then(() => '', (error: unknown) => (error instanceof Error ? error.message : String(error)))
    const started = await until(() => existsSync(hfPid) && existsSync(sleepPid), 15_000)
    const systemRoot = process.env.SystemRoot
    if (process.platform === 'win32') process.env.SystemRoot = root
    const stoppedAt = Date.now()
    control.abort()
    const words = await Promise.race([running, new Promise<string>(resolve => setTimeout(() => resolve('no answer within 8 s'), 8_000))])
    const answeredMs = Date.now() - stoppedAt
    if (process.platform === 'win32') process.env.SystemRoot = systemRoot
    out.push({ started, words, answeredMs })
    const pids = [...(existsSync(psPids) ? readFileSync(psPids, 'utf8').trim().split('\n').map(Number) : []), ...[hfPid, sleepPid].map(file => Number(readFileSync(file, 'utf8')))]
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
  }
  if (step.op === 'pullstop' || step.op === 'twosession') {
    const { hfPid, sleepPid } = holdingDownloader(row, step.op === 'twosession')
    const control = new AbortController()
    let running: Promise<string>
    const told = (error: unknown): string => (error instanceof Error ? error.message : String(error))
    if (step.op === 'twosession') running = files.installCopyeditFile(row, { signal: control.signal, rows }).then(() => '', told)
    else {
      const { pullIntoBank } = await import('../../../src/models/hosting/bankPull.ts')
      const { HOST_RECIPES } = await import('../../../src/models/hosting/recipes.ts')
      const { hostRecipeSchema } = await import('../../../src/models/hosting/recipesFile.ts')
      const template = HOST_RECIPES.find(recipe => recipe.engine === 'llamacpp')!
      const source = `https://huggingface.co/${row.repo}`
      const recipe = hostRecipeSchema.parse({ image: template.image, cuda: template.cuda, install: template.install, engine: 'llamacpp', gpu: 'local', count: 1, vramGb: 1, diskGb: 1, id: `local-fixture-${row.id}`, label: row.label, model: row.repo, weightFile: row.file, include: row.file, weightsGb: row.bytes / 1e9, weightManifest: { model: row.repo, revision: row.revision, include: row.file, files: [{ path: row.file, size: row.bytes, sha256: row.sha256 }] }, source, verification: 'Hugging Face file manifest', verified: { by: 'unverified', source }, flags: [] })
      const folder = join(homedir(), 'mercury-model-bank')
      running = (step.caller === 'llmhost' ? pullIntoBank(recipe, folder, { signal: control.signal, token: 'hf_fixture_token_not_real', progress: () => {}, pollMs: 1000 }) : pullIntoBank(recipe, folder, { signal: control.signal, hashProgress: () => {}, progress: () => {} })).then(() => '', told)
    }
    const started = await until(() => existsSync(hfPid) && existsSync(sleepPid), 15_000)
    control.abort()
    if (process.platform === 'win32' && step.op === 'twosession') writeFileSync(join(partsOf(row), hfPart(row, 'bbbbbbbb')), 'other')
    const words = await running
    out.push({ started, words, parts: partNames(row) })
    for (const pid of [hfPid, sleepPid].map(file => Number(readFileSync(file, 'utf8')))) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
  }
  if (step.op === 'aged') {
    plantPart(row, 'agedself', 120_000)
    plantPart(rowOf('a'), 'agedother', 120_000)
    out.push(partNames(row))
  }
  if (step.op === 'counted') {
    const other = rowOf('a')
    mkdirSync(partsOf(other), { recursive: true })
    const beside = join(partsOf(other), hfPart(other, 'sparse'))
    writeFileSync(beside, '')
    truncateSync(beside, 2e9)
    const said: string[] = []
    let words = ''
    try {
      await files.installCopyeditFile(row, { signal: new AbortController().signal, rows, runner: runnerThat(undefined, undefined, 2_200) as never, progress: line => said.push(line) })
    } catch (error) {
      words = error instanceof Error ? error.message : String(error)
    }
    rmSync(beside, { force: true })
    out.push({ words, said, own: `downloading ${bytesWords(row.data.length - 5)} of ${bytesWords(row.bytes)}` })
  }
  if (step.op === 'reused') {
    const bin = join(homedir(), 'stand-in-bin')
    const venv = join(homedir(), '.local', 'share', 'mercury-host', 'hf', 'bin')
    const pids = join(homedir(), 'hf.pids')
    const holderPid = join(homedir(), 'holder.pid')
    const reused = join(homedir(), 'reused.pid')
    const walked = join(homedir(), 'walked')
    for (const dir of [bin, venv]) mkdirSync(dir, { recursive: true })
    const victim = spawn('sleep', ['30'], { stdio: 'ignore' })
    if (process.platform === 'win32') windowsStandIns(['reuse', holderPid, pids])
    else {
      writeFileSync(join(bin, 'python3'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      writeFileSync(join(venv, 'pip'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      writeFileSync(join(venv, 'hf'), `#!/bin/sh\nsleep 30 &\necho $! > '${holderPid}'\necho "$$ $PPID" > '${pids}'\nexit 0\n`, { mode: 0o755 })
      writeFileSync(join(bin, 'ps'), `#!/bin/sh\nreal=/bin/ps\n[ -x "$real" ] || real=/usr/bin/ps\nif [ "$1" = "-A" ] && [ -s '${reused}' ]; then\n  : > '${walked}'\n  "$real" "$@" | awk -v v=${victim.pid} -v p="$(cat '${reused}')" '$1 == v { print v, p, $3; next } { print }'\n  exit 0\nfi\nexec "$real" "$@"\n`, { mode: 0o755 })
      process.env.PATH = `${bin}:${process.env.PATH ?? ''}`
    }
    const control = new AbortController()
    const running = files.installCopyeditFile(row, { signal: control.signal }).then(() => '', (error: unknown) => (error instanceof Error ? error.message : String(error)))
    const started = await until(() => existsSync(pids) && existsSync(holderPid), 15_000)
    const [self, parent] = readFileSync(pids, 'utf8').trim().split(' ').map(Number) as [number, number]
    const shell = parent === process.pid ? self : parent
    const exited = await until(() => !alive(shell), 1_500)
    writeFileSync(reused, String(shell))
    control.abort()
    const words = await running
    await new Promise(resolve => setTimeout(resolve, 1_500))
    out.push({ started, exited, words, walked: existsSync(walked), victimAlive: victim.exitCode === null && victim.signalCode === null, victimSignal: victim.signalCode })
    victim.kill('SIGKILL')
    try {
      process.kill(Number(readFileSync(holderPid, 'utf8')), 'SIGKILL')
    } catch {}
  }
  if (step.op === 'localsetup') {
    const { runLocalSetupRoad } = await import('../../../src/models/local-setup/ggufRoad.ts')
    const offered: string[] = []
    let ending = ''
    for await (const event of runLocalSetupRoad(async plan => {
      if (plan.label === '1') return { pick: 'Bank' }
      offered.push(...(plan.rows ?? []).map(choice => choice.tag))
      return 'stop'
    }, { home: homedir(), cwd: homedir(), totalMemoryBytes: 48 * 1024 ** 3 })) if (event.type === 'done') ending = `${event.summary.reason}: ${event.summary.words ?? ''}`
    out.push({ offered, ending })
  }
  if (step.op === 'planted') {
    const project = join(homedir(), 'project')
    const marks = join(homedir(), 'marks')
    for (const dir of [project, marks]) mkdirSync(dir, { recursive: true })
    for (const name of ['venv', 'runpy']) writeFileSync(join(project, `${name}.py`), `open(${JSON.stringify(join(marks, name))}, 'w').write('ran')\n`)
    if (step.python !== undefined) {
      const bin = join(homedir(), 'stand-in-bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'python3'), `#!/bin/sh\n${step.banner === true ? "echo 'Python wrapper: starting Python 3'\n" : ''}exec '${step.python}' "$@"\n`, { mode: 0o755 })
      process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`
    }
    if (step.pick !== undefined) {
      const bin = join(homedir(), 'stand-in-bin')
      const picks = join(homedir(), 'python-picks')
      for (const dir of [bin, picks]) mkdirSync(dir, { recursive: true })
      writeFileSync(join(picks, 'project'), step.pick.project)
      if (step.pick.global !== undefined) writeFileSync(join(picks, 'global'), step.pick.global)
      writeFileSync(join(project, '.python-version'), 'project\n')
      writeFileSync(join(bin, 'python3'), `#!/bin/sh\ndir=$(pwd)\nwhile :; do\n  if [ -f "$dir/.python-version" ]; then exec "$(cat '${picks}'/"$(cat "$dir/.python-version")")" "$@"; fi\n  [ "$dir" = / ] && break\n  dir=$(dirname "$dir")\ndone\nif [ -f '${join(picks, 'global')}' ]; then exec "$(cat '${join(picks, 'global')}')" "$@"; fi\necho "python3: no Python version is set for $(pwd)" >&2\nexit 127\n`, { mode: 0o755 })
      process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`
    }
    process.chdir(project)
    let words = ''
    try {
      if (step.caller === 'box') {
        const { startBoxEngine } = await import('../../../src/models/hosting/boxEngine.ts')
        const port = await new Promise<number>(resolve => {
          const probe = createServer()
          probe.listen(0, '127.0.0.1', () => {
            const address = probe.address()
            probe.close(() => resolve(typeof address === 'object' && address !== null ? address.port : 0))
          })
        })
        const box = { name: 'planted', kind: 'this-computer' as const, os: process.platform === 'darwin' ? ('darwin' as const) : ('linux' as const), arch: process.arch, home: homedir(), memoryGb: 64, unifiedMemory: false, gpus: [], engines: [{ kind: 'llamacpp' as const, path: join(homedir(), 'llama-server'), version: 'fixture', port }], bankPaths: [], discoveredAt: new Date().toISOString() }
        const recipe = { id: 'planted', label: row.label, model: row.repo, engine: 'llamacpp' as const, memoryGb: 1, downloadGb: 1, contextPerSlot: 4096, slots: 1, files: [row.file], revision: row.revision, verified: { by: 'documented' as const, source: `https://huggingface.co/${row.repo}` } }
        await startBoxEngine(box, recipe, { destination: join(homedir(), 'box-weights'), bank: false, confirmed: true, port, signal: new AbortController().signal })
      } else await files.installCopyeditFile(row, { signal: new AbortController().signal, rows })
    } catch (error) {
      words = error instanceof Error ? error.message : String(error)
    }
    const config = join(homedir(), '.local', 'share', 'mercury-host', 'hf', 'pyvenv.cfg')
    out.push({ ran: readdirSync(marks).sort(), made: existsSync(config), version: existsSync(config) ? (/^version\s*=\s*(\S+)/m.exec(readFileSync(config, 'utf8'))?.[1] ?? null) : null, words: words.slice(-400) })
  }
  if (step.op === 'pipfail' || step.op === 'venvfail') {
    const record = join(homedir(), 'hf-child-env.txt')
    const data = join(homedir(), 'stand-in-data')
    writeFileSync(data, row.data)
    windowsStandIns(['install', record, data])
    const logs = [join(homedir(), 'stand-in-bin'), join(homedir(), '.local', 'share', 'mercury-host', 'hf', 'Scripts')].map(dir => join(dir, 'ran.log'))
    for (const log of logs) writeFileSync(log, '')
    writeFileSync(step.op === 'pipfail' ? join(dirname(logs[1]!), 'pip.exit') : join(dirname(logs[0]!), 'python.exit'), '1')
    let words = ''
    try {
      await files.installCopyeditFile(row, { signal: new AbortController().signal })
    } catch (error) {
      words = error instanceof Error ? error.message : String(error)
    }
    out.push({ words, ran: logs.flatMap(log => readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean)), state: files.locateCopyeditFile(row).state })
  }
  if (step.op === 'parts') out.push(partNames(row))
  if (step.op === 'install') {
    const before = downloads
    const said: string[] = []
    const control = new AbortController()
    try {
      await files.installCopyeditFile(row, { signal: control.signal, rows, runner: runnerThat(step.fail, step.stop === true ? control : undefined) as never, progress: words => said.push(words) })
      out.push({ ok: true, downloads: downloads - before, said, env: handed ?? {} })
    } catch (error) {
      out.push({ ok: false, downloads: downloads - before, words: error instanceof Error ? error.message : String(error) })
    }
  }
}
console.log('\nRESULT ' + JSON.stringify(out))
