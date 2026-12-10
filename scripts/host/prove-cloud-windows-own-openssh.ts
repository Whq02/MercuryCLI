import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

if (process.platform !== 'win32') skipProof('cloud-windows-own-openssh', 'only Windows chooses between its own OpenSSH and other builds')

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1200)}`}`)
}

const windowsOwn = (folder: string): boolean => {
  const ssh = join(folder, 'ssh.exe')
  if (!existsSync(ssh)) return false
  const said = spawnSync(ssh, ['-V'], { encoding: 'utf8', windowsHide: true })
  return `${said.stderr ?? ''}${said.stdout ?? ''}`.includes('OpenSSH_for_Windows')
}
const otherSsh = (process.env.PATH ?? '').split(delimiter).filter(folder => existsSync(join(folder, 'ssh.exe')) && !windowsOwn(folder))
const withoutWindowsOwn = (process.env.PATH ?? '').split(delimiter).filter(folder => !windowsOwn(folder)).join(delimiter)

const withEnv = (names: Record<string, string>): NodeJS.ProcessEnv => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !Object.keys(names).some(own => own.toUpperCase() === name.toUpperCase())))
  return { ...env, ...names }
}

const scratch = mkdtempSync(join(tmpdir(), 'windows-own-openssh-'))
try {
  const home = join(scratch, 'home')
  mkdirSync(home)
  const hostAdd = (names: Record<string, string>): { status: number | null; said: string } => {
    const ran = spawnSync(nodeBinPath(), [builtDist(), 'host', 'add', 'probe', '--ssh', '127.0.0.1', '--port', '1', '--os', 'linux'], { cwd: scratch, env: withEnv({ ...names, HOME: home, USERPROFILE: home, MERCURY_CONFIG_DIR: join(home, '.mercury') }), encoding: 'utf8', timeout: 60_000, windowsHide: true })
    return { status: ran.status, said: `${ran.stdout ?? ''}${ran.stderr ?? ''}` }
  }
  const windows = join(scratch, 'windows')
  mkdirSync(join(windows, 'System32'), { recursive: true })
  copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rsaenh.dll'), join(windows, 'System32', 'rsaenh.dll'))
  const refused = hostAdd({ SystemRoot: windows, PATH: withoutWindowsOwn })
  check(`with no OpenSSH of Windows' own (SystemRoot names a folder that holds only the crypto provider Node starts with, and PATH has only ${otherSsh.length === 0 ? 'no ssh at all' : `another build: ${otherSsh.join(', ')}`}), host add refuses in one sentence that names the OpenSSH Client and the command that adds it, and runs no other ssh`, refused.status === 1 && refused.said.includes('OpenSSH Client') && refused.said.includes('Add-WindowsCapability') && !refused.said.includes('ssh exited'), refused)
  const ran = hostAdd({ PATH: withoutWindowsOwn })
  check('with Windows\' own OpenSSH under SystemRoot and another build first on PATH, host add runs Windows\' own: it meets the closed port and says nothing (the other build would say \'connect to host … Connection refused\'), and no refusal is printed', ran.status === 1 && ran.said.includes('ssh exited 255') && !/connect to host/i.test(ran.said) && !ran.said.includes('Add-WindowsCapability'), ran)
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '✅ cloud windows own openssh: cloud and host run only Windows\' own OpenSSH, and refuse in words where it is absent' : `❌ cloud windows own openssh: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
