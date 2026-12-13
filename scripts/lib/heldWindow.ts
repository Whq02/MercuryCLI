import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { vshotBudgetMs } from './captureDriver.ts'
import { childEnded } from './processGroup.ts'
import { untilAsync } from './untilAsync.ts'

const WINDOWS = process.platform === 'win32'
const SYSTEM32 = join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32')

const PTY_HOLDER = [
  'import fcntl, os, pty, select, struct, sys, termios',
  'pid, master = pty.fork()',
  'if pid == 0:',
  '    os.execv(sys.argv[1], sys.argv[1:])',
  "fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))",
  'while True:',
  '    ready, _, _ = select.select([master, sys.stdin], [], [], 0.2)',
  '    if master in ready:',
  '        try:',
  '            if not os.read(master, 65536):',
  '                break',
  '        except OSError:',
  '            break',
  '    if sys.stdin in ready:',
  '        os.close(master)',
  '        break',
  'os.waitpid(pid, 0)',
  '',
].join('\n')

const CLOSE_BUTTON = (pid: number): string =>
  [
    "$api = Add-Type -Name Console -Namespace CloseButton -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool FreeConsole(); [DllImport(\"kernel32.dll\")] public static extern bool AttachConsole(uint pid); [DllImport(\"kernel32.dll\")] public static extern System.IntPtr GetConsoleWindow(); [DllImport(\"user32.dll\")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr w, System.IntPtr l);'",
    '[void]$api::FreeConsole()',
    `if (-not $api::AttachConsole(${pid})) { exit 2 }`,
    '$window = $api::GetConsoleWindow()',
    '[void]$api::FreeConsole()',
    'if ($window -eq [IntPtr]::Zero) { exit 3 }',
    'if ($api::PostMessage($window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { exit 0 } else { exit 4 }',
  ].join('; ')

export type HeldWindow = { pid: number; close(): void }
export type WindowHolder = { open(cwd: string, prompt?: string): Promise<HeldWindow | null>; end(): void }

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function windowPids(home: string): number[] {
  const dir = join(home, 'sessions')
  return (existsSync(dir) ? readdirSync(dir) : [])
    .filter(name => /^\d+\.json$/.test(name))
    .filter(name => {
      try {
        return (JSON.parse(readFileSync(join(dir, name), 'utf8')) as { kind?: string }).kind === 'interactive'
      } catch {
        return false
      }
    })
    .map(name => Number(name.slice(0, -5)))
}

export function windowHolder(at: { home: string; command: readonly string[]; python: string; env: () => NodeJS.ProcessEnv }): WindowHolder {
  const holders: ChildProcess[] = []
  return {
    async open(cwd, prompt) {
      const known = new Set(windowPids(at.home))
      const argv = [...at.command, ...(prompt === undefined ? [] : [prompt])]
      const holder = WINDOWS
        ? spawn(join(SYSTEM32, 'conhost.exe'), argv, { cwd, env: at.env(), windowsHide: true, stdio: 'ignore' })
        : spawn(at.python, ['-c', PTY_HOLDER, ...argv], { cwd, env: at.env(), stdio: ['pipe', 'ignore', 'inherit'] })
      holders.push(holder)
      let pid: number | undefined
      await untilAsync(() => (pid = windowPids(at.home).find(candidate => !known.has(candidate) && alive(candidate))) !== undefined, vshotBudgetMs(60_000), 300)
      if (pid === undefined) return null
      const opened = pid
      return {
        pid: opened,
        close: () => {
          if (!WINDOWS) {
            holder.stdin?.end('close\n')
            return
          }
          const pressed = spawnSync(join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', CLOSE_BUTTON(opened)], { windowsHide: true, encoding: 'utf8' })
          if (pressed.status !== 0) console.log(`  the close button was not pressed: status ${pressed.status} ${pressed.stderr ?? ''}`)
        },
      }
    },
    end() {
      for (const holder of holders) {
        if (childEnded(holder)) continue
        if (WINDOWS && holder.pid !== undefined) spawnSync(join(SYSTEM32, 'taskkill.exe'), ['/T', '/F', '/PID', String(holder.pid)], { stdio: 'ignore', windowsHide: true })
        else holder.kill('SIGKILL')
      }
    },
  }
}
