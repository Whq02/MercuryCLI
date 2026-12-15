export function childGetsOwnProcessGroup(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32'
}

type ProcessStartProbeKind = 'win32-native' | 'linux-proc' | 'posix-ps'

export function processStartProbeKind(): ProcessStartProbeKind {
  const platform: NodeJS.Platform = process.platform
  return platform === 'win32' ? 'win32-native' : platform === 'linux' ? 'linux-proc' : 'posix-ps'
}

export type AvailableMemoryReader = 'vm_stat' | 'meminfo' | 'counter' | 'free'

export function availableMemoryReader(): AvailableMemoryReader {
  const platform: NodeJS.Platform = process.platform
  return platform === 'darwin' ? 'vm_stat' : platform === 'linux' ? 'meminfo' : platform === 'win32' ? 'counter' : 'free'
}

export function processListCommand(): {
  file: string
  args: string[]
  timeoutMs: number
} {
  const platform: NodeJS.Platform = process.platform
  return platform === 'win32'
    ? {
        file: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }",
        ],
        timeoutMs: 8000,
      }
    : {
        file: 'ps',
        args: ['-axo', 'pid=,command='],
        timeoutMs: 3000,
      }
}

export function posixExitSignalsCount(): boolean {
  const platform: NodeJS.Platform = process.platform
  return platform !== 'win32'
}

export function isOwnKillExitCode(killedByMercury: boolean, code: number): boolean {
  const platform: NodeJS.Platform = process.platform
  return killedByMercury && platform === 'win32' && (code === 1 || code === 137)
}

export function wasEndedByProcessTreeKill(
  signalCode: NodeJS.Signals | null,
  endedCount: number,
  exitCode: number | null,
): boolean {
  const platform: NodeJS.Platform = process.platform
  return signalCode !== null || (platform === 'win32' && endedCount > 0 && exitCode !== 0)
}

const MSYS_COUNTS_A_SIGNAL_BY = 256
const MSYS_SIGNALS = 64

export function msysSignalExitCode(status: number, underMsys: boolean, platform: string = process.platform): number {
  const signal = status / MSYS_COUNTS_A_SIGNAL_BY
  return platform === 'win32' && underMsys && Number.isInteger(signal) && signal >= 1 && signal <= MSYS_SIGNALS ? 128 + signal : status
}

export function canReraiseOwnSignal(): boolean {
  const platform: NodeJS.Platform = process.platform
  return platform !== 'win32'
}

export function killSignalForChild(signal: NodeJS.Signals): NodeJS.Signals | undefined {
  const platform: NodeJS.Platform = process.platform
  return platform === 'win32' ? undefined : signal
}

export function supportsGracefulSigterm(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32'
}

type ProcessTreeEndMethod = 'win32-taskkill' | 'posix-group'

export function processTreeEndMethod(): ProcessTreeEndMethod {
  const platform: NodeJS.Platform = process.platform
  return platform === 'win32' ? 'win32-taskkill' : 'posix-group'
}

export function posixProcessTableSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32'
}

export function loadAverageSupported(): boolean {
  const platform: NodeJS.Platform = process.platform
  return platform !== 'win32'
}

type ParentPidProbeKind = 'win32-ancestors' | 'posix-ps'

export function parentPidProbeKind(): ParentPidProbeKind {
  const platform: NodeJS.Platform = process.platform
  return platform === 'win32' ? 'win32-ancestors' : 'posix-ps'
}

export function ancestorPidsCommand(
  pid: number,
  maxDepth: number,
): { file: string; args: string[] } {
  const platform: NodeJS.Platform = process.platform
  if (platform === 'win32') {
    const script = `$p=${pid};$out=@();for($i=0;$i -lt ${maxDepth};$i++){$proc=Get-CimInstance Win32_Process -Filter "ProcessId=$p" -ErrorAction SilentlyContinue;if(-not $proc){break};$pp=$proc.ParentProcessId;if(-not $pp -or $pp -eq 0){break};$out+=$pp;$p=$pp};$out -join ','`
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
  }
  const script = `p=${pid}; i=0; while [ $i -lt ${maxDepth} ]; do pp=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' '); if [ -z "$pp" ] || [ "$pp" = "0" ] || [ "$pp" = "1" ]; then break; fi; echo "$pp"; p=$pp; i=$((i+1)); done`
  return { file: 'sh', args: ['-c', script] }
}

type ProcessQueryTool = 'tasklist' | 'ps'

export function processQueryTool(platform: NodeJS.Platform = process.platform): ProcessQueryTool {
  return platform === 'win32' ? 'tasklist' : 'ps'
}

type ProcessUserSource = 'table' | 'uid'

export function processUserSource(): ProcessUserSource {
  const platform: NodeJS.Platform = process.platform
  return platform === 'win32' ? 'table' : 'uid'
}
