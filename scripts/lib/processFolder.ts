import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { sep } from 'node:path'

export type Standing = { pid: number; command: string }

const within = (folder: string, path: string): boolean => path === folder || path.startsWith(folder + sep)

function commandOf(pid: number): string {
  try {
    return process.platform === 'linux' ? readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim() : execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  } catch {
    return 'ended'
  }
}

export function folderOfProcess(pid: number): string | null {
  if (process.platform === 'win32') return null
  try {
    if (process.platform === 'linux') return realpathSync(readlinkSync(`/proc/${pid}/cwd`))
    const named = /^n(.+)$/m.exec(execFileSync('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' }))?.[1]
    return named === undefined ? `unread: the system named no folder for process ${pid}` : realpathSync(named)
  } catch (error) {
    return `unread: ${String(error)}`
  }
}

export function processesStandingIn(folder: string): Standing[] | null {
  if (process.platform === 'win32') return null
  const pids: number[] = []
  if (process.platform === 'linux') {
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      try {
        if (within(folder, readlinkSync(`/proc/${name}/cwd`))) pids.push(Number(name))
      } catch {
        continue
      }
    }
  } else {
    let listed = ''
    try {
      listed = execFileSync('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fpn'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    } catch (error) {
      listed = String((error as { stdout?: unknown }).stdout ?? '')
    }
    let pid = 0
    for (const line of listed.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1))
      else if (line.startsWith('n') && pid !== process.pid && within(folder, line.slice(1))) pids.push(pid)
    }
  }
  return pids.map(pid => ({ pid, command: commandOf(pid).slice(0, 200) }))
}
