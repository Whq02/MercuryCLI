import { spawn } from 'node:child_process'
import { join } from 'node:path'

type RunEnd = { code: number | null; stdout: string; stderr: string; tookMs: number }
type RunOptions = { cwd: string; env: NodeJS.ProcessEnv }
export type CutRun = { cut(signal: NodeJS.Signals): void; done: Promise<RunEnd> }

const CONSOLE_EVENTS: Partial<Record<NodeJS.Signals, string>> = { SIGINT: '0', SIGBREAK: '1' }

const CONSOLE_HOST = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$sender = Join-Path ([System.IO.Path]::GetTempPath()) "console-cut-$PID.exe"
Add-Type -OutputType ConsoleApplication -OutputAssembly $sender -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ConsoleCut {
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GenerateConsoleCtrlEvent(uint ev, uint group);
  public static int Main(string[] args) {
    FreeConsole();
    if (!AttachConsole(uint.Parse(args[0]))) return Marshal.GetLastWin32Error();
    SetConsoleCtrlHandler(IntPtr.Zero, true);
    return GenerateConsoleCtrlEvent(uint.Parse(args[1]), 0) ? 0 : Marshal.GetLastWin32Error();
  }
}
'@
$heed = Add-Type -Name Heed -Namespace ConsoleCut -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);'
[void]$heed::SetConsoleCtrlHandler([IntPtr]::Zero, $false)
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $env:CONSOLE_CUT_FILE
$start.Arguments = $env:CONSOLE_CUT_ARGS
$start.WorkingDirectory = $env:CONSOLE_CUT_CWD
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$child = [System.Diagnostics.Process]::Start($start)
$child.StandardInput.Close()
$out = $child.StandardOutput.ReadToEndAsync()
$err = $child.StandardError.ReadToEndAsync()
$asks = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$next = $asks.ReadLineAsync()
while (-not $child.WaitForExit(50)) {
  if (-not $next.IsCompleted -or $null -eq $next.Result) { continue }
  if ($next.Result -eq 'kill') {
    $child.Kill()
  } else {
    $send = New-Object System.Diagnostics.ProcessStartInfo($sender, "$($child.Id) $($next.Result)")
    $send.UseShellExecute = $false
    $send.CreateNoWindow = $true
    [System.Diagnostics.Process]::Start($send).WaitForExit()
  }
  $next = $asks.ReadLineAsync()
}
$child.WaitForExit()
$ms = $clock.ElapsedMilliseconds
Remove-Item -LiteralPath $sender -Force
[Console]::Out.Write((ConvertTo-Json -Compress @{ code = $child.ExitCode; stdout = $out.Result; stderr = $err.Result; ms = $ms }))
`

const windowsArgument = (arg: string): string => (/^[^\s"]+$/.test(arg) ? arg : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`)

function spawnInOwnConsole(file: string, args: readonly string[], options: RunOptions): CutRun {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const host = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', CONSOLE_HOST], {
    env: { ...options.env, CONSOLE_CUT_FILE: file, CONSOLE_CUT_ARGS: args.map(windowsArgument).join(' '), CONSOLE_CUT_CWD: options.cwd },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let report = ''
  let failure = ''
  host.stdout!.on('data', chunk => (report += String(chunk)))
  host.stderr!.on('data', chunk => (failure += String(chunk)))
  return {
    cut: signal => host.stdin!.write(`${CONSOLE_EVENTS[signal] ?? 'kill'}\n`),
    done: new Promise((resolve, reject) => {
      host.once('error', reject)
      host.once('close', code => {
        try {
          const end = JSON.parse(report) as { code: number | null; stdout: string; stderr: string; ms: number }
          resolve({ code: end.code, stdout: end.stdout, stderr: end.stderr, tookMs: end.ms })
        } catch {
          reject(new Error(`the console host ended with ${String(code)} and no report: ${failure.trim()}`))
        }
      })
    }),
  }
}

export function spawnDirect(file: string, args: readonly string[], options: RunOptions): CutRun {
  const started = Date.now()
  const child = spawn(file, [...args], { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', bytes => { stdout += String(bytes) })
  child.stderr.on('data', bytes => { stderr += String(bytes) })
  return { cut: signal => { child.kill(signal) }, done: new Promise(resolve => child.once('close', code => resolve({ code, stdout, stderr, tookMs: Date.now() - started }))) }
}

export function spawnCuttable(file: string, args: readonly string[], options: RunOptions): CutRun {
  return process.platform === 'win32' ? spawnInOwnConsole(file, args, options) : spawnDirect(file, args, options)
}
