import { execFileSync, spawn, spawnSync, type StdioOptions } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import type { LayoutRoots } from './installLayout.js'
import { commandOnPath, notMercurysOnPath } from './installPath.js'
import { NIX_UPDATE_WORDS, npmPackageJsonOf, type ForeignInstaller, type InstallProvenanceV1 } from './installProvenance.js'
import { errorMessage } from '../errors/errors.js'
import { hostEnv } from '../environment/hostEnv.js'
import { shellBinarySpec, shellCommandSpec } from '../host-os/spawn.js'

const CONSENT_SUFFIX = ' [y/N] '

export function installerConsentQuestion(installer: ForeignInstaller & { updateCommand: string }): string {
  return `This Mercury was installed by ${installer.name}. Run \`${installer.updateCommand}\` now?`
}

export function installerRoadWords(installer: ForeignInstaller, action: 'update' | 'rollback' | 'install' = 'update'): string {
  if (installer.updateCommand === null) return action === 'rollback'
    ? 'roll back the flake input or the profile that provides it'
    : action === 'install'
      ? 'manage it through the flake or the profile that provides it'
      : NIX_UPDATE_WORDS
  return `\`mercury update\` runs \`${installer.updateCommand}\``
}

export function askYesNo(
  question: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stderr,
): Promise<boolean> {
  return new Promise(resolve => {
    const rl = createInterface({ input, output })
    let settled = false
    const settle = (answer: boolean): void => {
      if (settled) return
      settled = true
      rl.close()
      resolve(answer)
    }
    rl.on('close', () => settle(false))
    rl.question(`${question}${CONSENT_SUFFIX}`, answer => settle(/^y(es)?$/i.test(answer.trim())))
  })
}

type InstallerRunOutcome =
  | { state: 'exited'; exitCode: number }
  | { state: 'not-found'; executable: string }
  | { state: 'failed'; note: string }

function startCommand(argv: string[], stdio: StdioOptions): ReturnType<typeof spawn> {
  const env = subprocessEnv()
  const spec = shellCommandSpec(argv, hostEnv().ComSpec)
  return spawn(spec.file, spec.args, {
    stdio,
    env,
    ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    windowsHide: true,
  })
}

export function runInstallerUpgrade(installer: ForeignInstaller & { updateCommand: string }, opts: { stdoutTo: 'inherit' | 'stderr' }): Promise<InstallerRunOutcome> {
  const argv = installer.updateCommand.split(' ')
  return new Promise(resolve => {
    const child = startCommand(argv, ['inherit', opts.stdoutTo === 'stderr' ? 'pipe' : 'inherit', 'inherit'])
    if (opts.stdoutTo === 'stderr') child.stdout?.pipe(process.stderr)
    child.once('error', error => {
      const code = (error as NodeJS.ErrnoException).code
      resolve(code === 'ENOENT' ? { state: 'not-found', executable: argv[0] ?? '' } : { state: 'failed', note: error.message })
    })
    child.once('close', (code, signal) => resolve({ state: 'exited', exitCode: code ?? (signal ? 1 : 0) }))
  })
}

type VersionAfterUpgrade =
  | { state: 'read'; version: string; command: string; record?: string }
  | { state: 'no-command' }
  | { state: 'unreadable'; command: string; note: string }
  | { state: 'not-mercurys'; command: string; note: string }

const VERSION = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/

function versionFromRecord(command: string, installed: Pick<InstallProvenanceV1, 'kind' | 'invokedPath'>): VersionAfterUpgrade {
  const record = npmPackageJsonOf(installed)
  if (record === null) return { state: 'not-mercurys', command, note: 'this install keeps no record of its version that Mercury reads' }
  try {
    const written = (JSON.parse(readFileSync(record, 'utf8')) as { version?: unknown }).version
    const version = typeof written === 'string' ? written.match(VERSION)?.[0] : undefined
    return version === undefined ? { state: 'not-mercurys', command, note: `${record} names no version` } : { state: 'read', version, command, record }
  } catch (error) {
    return { state: 'not-mercurys', command, note: `${record} was not read (${errorMessage(error)})` }
  }
}

function versionOutput(command: string): string {
  const env = subprocessEnv()
  const spec = shellBinarySpec(command, ['--version', '--'], hostEnv().ComSpec)
  if (spec.windowsVerbatimArguments) {
    const r = spawnSync(spec.file, spec.args, {
      encoding: 'utf8',
      timeout: 60_000,
      env,
      windowsVerbatimArguments: true,
      windowsHide: true,
    })
    if (r.error) throw r.error
    return String(r.stdout ?? '')
  }
  return execFileSync(spec.file, spec.args, { encoding: 'utf8', timeout: 60_000, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
}

export function readVersionAfterUpgrade(roots: LayoutRoots, installed: Pick<InstallProvenanceV1, 'kind' | 'invokedPath'>): VersionAfterUpgrade {
  const found = commandOnPath(roots)
  if (found.state === 'absent') return { state: 'no-command' }
  const other = notMercurysOnPath(roots, found)
  if (other !== null) return versionFromRecord(other, installed)
  const command = found.resolved
  try {
    const printed = versionOutput(command).trim()
    const version = printed.split(/\r?\n/)[0]?.match(VERSION)?.[0]
    return version
      ? { state: 'read', version, command }
      : { state: 'unreadable', command, note: `--version printed "${printed.slice(0, 120)}"` }
  } catch (error) {
    return { state: 'unreadable', command, note: error instanceof Error ? error.message.slice(0, 200) : String(error) }
  }
}
