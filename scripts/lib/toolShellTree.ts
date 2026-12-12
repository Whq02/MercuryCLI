import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

export const SHELL_PID_COMMAND = process.platform === 'win32'
  ? "{ cat /proc/$$/winpid 2>/dev/null || ps -p $$ | awk 'NR == 2 { print $4 }'; }"
  : 'echo $$'

type ShellTreeRow = { pid: number; ppid: number; name: string }

function parseRows(text: string): ShellTreeRow[] {
  const rows: ShellTreeRow[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line)
    if (!match) continue
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), name: match[3]! })
  }
  return rows
}

function windowsProcesses(pipeline: string): { read: boolean; rows: ShellTreeRow[]; said: string } {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `${pipeline} | ForEach-Object { ($_.ProcessId, $_.ParentProcessId, $_.Name) -join ' ' }`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  return { read: result.status === 0, rows: parseRows(result.stdout ?? ''), said: `${result.error?.message ?? ''} ${result.stderr ?? ''}`.trim() }
}

export function windowsProcessesNaming(path: string): ShellTreeRow[] {
  const listed = windowsProcesses(`Get-CimInstance Win32_Process | Where-Object { "$($_.ExecutablePath) $($_.CommandLine)".IndexOf('${path.replace(/'/g, "''")}', [StringComparison]::OrdinalIgnoreCase) -ge 0 }`)
  if (!listed.read) throw new Error(`the processes that name ${path} could not be listed: ${listed.said || 'Windows PowerShell did not answer'}`)
  return listed.rows
}

export async function windowsProcessesNamingUntil(path: string, settled: (rows: ShellTreeRow[]) => boolean, budgetMs: number): Promise<ShellTreeRow[]> {
  const deadline = Date.now() + budgetMs
  for (;;) {
    const rows = windowsProcessesNaming(path)
    if (settled(rows) || Date.now() >= deadline) return rows
    await Bun.sleep(250)
  }
}

export function shellTreeChain(rows: readonly ShellTreeRow[], names: readonly string[]): ShellTreeRow[] {
  const below = (chain: ShellTreeRow[]): ShellTreeRow[] => {
    const name = names[chain.length]
    if (name === undefined) return chain
    for (const row of rows) {
      if (row.name !== name || (chain.length > 0 && row.ppid !== chain.at(-1)!.pid)) continue
      const found = below([...chain, row])
      if (found.length === names.length) return found
    }
    return []
  }
  return below([])
}

export function shellTreeRows(root: number): ShellTreeRow[] {
  if (!Number.isInteger(root) || root <= 1) return []
  if (process.platform === 'win32') return windowsProcesses(`Get-CimInstance Win32_Process -Filter 'ProcessId = ${root} OR ParentProcessId = ${root}'`).rows
  const result = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,stat=,comm='], { encoding: 'utf8' })
  const rows: ShellTreeRow[] = []
  for (const line of (result.stdout ?? '').split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)/.exec(line)
    if (!match || match[3]!.startsWith('Z')) continue
    const row = { pid: Number(match[1]), ppid: Number(match[2]), name: match[4]! }
    if (row.pid === root || row.ppid === root) rows.push(row)
  }
  return rows
}

export function shellTreeWords(rows: readonly ShellTreeRow[]): string {
  return rows.map(row => `${row.pid} ${row.name} (parent ${row.ppid})`).join(', ')
}
