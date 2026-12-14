import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GoSnapshot } from './goSnapshot.js'
import type { LSPClient } from './LSPClient.js'
import type { LSPServerInstance } from './LSPServerInstance.js'
import { languageServerEnv } from '../../platform/processes/subprocessEnv.js'

function linuxSocketFilter(): Buffer {
  const x64 = process.arch === 'x64'
  if (!x64 && process.arch !== 'arm64') throw new Error('write confinement unavailable on this architecture')
  const auditArch = x64 ? 0xc000003e : 0xc00000b7
  const loadWord = (offset: number) => [0x20, 0, 0, offset]
  const ifEqual = (word: number, yes: number, no: number) => [0x15, yes, no, word]
  const ifAtLeast = (word: number, yes: number, no: number) => [0x35, yes, no, word]
  const verdict = (code: number) => [6, 0, 0, code]
  const socket = x64 ? 41 : 198, connect = x64 ? 42 : 203, ioUringSetup = 425
  const instructions = [
    loadWord(4), ifEqual(auditArch, 1, 0), verdict(0),
    loadWord(0), ifAtLeast(0x40000000, 0, 1), verdict(0),
    ...[socket, connect, ioUringSetup].flatMap(n => [ifEqual(n, 0, 1), verdict(0x50001)]),
    verdict(0x7fff0000),
  ]
  const bytes = Buffer.alloc(8 * instructions.length)
  instructions.forEach(([code, yes, no, value], i) => {
    bytes.writeUInt16LE(code!, i * 8)
    bytes[i * 8 + 2] = yes!
    bytes[i * 8 + 3] = no!
    bytes.writeUInt32LE(value!, i * 8 + 4)
  })
  return bytes
}
let cachedDisableUserns: boolean | undefined
let cachedBwrapProbeError: string | null | undefined

function bwrapSupportsDisableUserns(): boolean {
  if (cachedDisableUserns !== undefined) return cachedDisableUserns
  const probed = spawnSync('/usr/bin/bwrap', ['--help'], { encoding: 'utf8', timeout: 5_000 })
  if (probed.status !== 0) return false
  cachedDisableUserns = `${probed.stdout ?? ''}${probed.stderr ?? ''}`.includes('--disable-userns')
  return cachedDisableUserns
}

function ensureBwrapUsable(supportsDisableUserns: boolean): void {
  if (cachedBwrapProbeError === undefined) {
    const probeCmd = existsSync('/bin/true') ? ['/bin/true'] : existsSync('/usr/bin/true') ? ['/usr/bin/true'] : ['/bin/sh', '-c', '']
    const probed = spawnSync('/usr/bin/bwrap', [
      '--unshare-all',
      ...(supportsDisableUserns ? ['--unshare-user', '--disable-userns'] : []),
      '--die-with-parent',
      '--new-session',
      '--ro-bind', '/', '/',
      '--dev', '/dev',
      '--proc', '/proc',
      '--cap-drop', 'ALL',
      '--',
      ...probeCmd,
    ], { encoding: 'utf8', timeout: 5_000 })
    if (probed.status === 0) {
      cachedBwrapProbeError = null
    } else {
      const firstLine = `${probed.stderr ?? ''}${probed.stdout ?? ''}`.trim().split(/\r?\n/)[0]
      const detail = firstLine || (probed.error ? probed.error.message : `exit ${probed.status ?? probed.signal ?? 'unknown'}`)
      if (probed.error === undefined && probed.signal === null) cachedBwrapProbeError = detail
      throw new Error(`write confinement unavailable: ${detail}`)
    }
  }
  if (cachedBwrapProbeError !== null) {
    throw new Error(`write confinement unavailable: ${cachedBwrapProbeError}`)
  }
}

export function classifyBwrapStartFailure(message: string): Error | null {
  const match = /server said:\s*(bwrap:[^\r\n]*)/i.exec(message)
  return match ? new Error(`write confinement unavailable: ${match[1]!.trim()}`) : null
}
function bwrapReadOnlyArgs(command: string, args: readonly string[], supportsDisableUserns: boolean, cache?: string): string[] {
  return [
    '--unshare-all',
    ...(supportsDisableUserns ? ['--unshare-user', '--disable-userns'] : []),
    '--die-with-parent',
    '--new-session',
    '--ro-bind', '/', '/',
    ...(cache ? ['--tmpfs', cache, '--chmod', '0700', cache] : []),
    '--dev', '/dev',
    '--proc', '/proc',
    '--cap-drop', 'ALL',
    '--seccomp', '3',
    '--args', '4',
    '--',
    command,
    ...args,
  ]
}

function serverEnvironment(server: LSPServerInstance, cache: string | undefined, extra: Record<string, string>): NodeJS.ProcessEnv {
  return { ...languageServerEnv(), ...server.config.env, ...(cache ? { GOPLSCACHE: cache, GOCACHE: cache, GOTMPDIR: cache, TMPDIR: cache } : {}), ...extra }
}

function readOnlySandbox(): '/usr/bin/sandbox-exec' | '/usr/bin/bwrap' | undefined {
  if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) return '/usr/bin/sandbox-exec'
  if (process.platform === 'linux' && existsSync('/usr/bin/bwrap')) return '/usr/bin/bwrap'
  return undefined
}

export async function startReadOnly(client: LSPClient, server: LSPServerInstance, cwd: string, cache?: string, extra: Record<string, string> = {}): Promise<void> {
  const { command, args = [] } = server.config
  const childEnv = serverEnvironment(server, cache, extra)
  const sandbox = readOnlySandbox()
  if (sandbox === '/usr/bin/sandbox-exec') {
    const profile = '(version 1)(deny default)(allow file-read* process-exec process-fork sysctl-read)' + (cache ? '(allow file-write* (subpath (param "CACHE")))' : '')
    await client.start('/usr/bin/sandbox-exec', [...(cache ? ['-D', `CACHE=${cache}`] : []), '-p', profile, command, ...args], { cwd, env: childEnv })
    return
  }
  if (sandbox === undefined) throw new Error('write confinement unavailable: no supported read-only language-server sandbox')
  const supportsDisableUserns = bwrapSupportsDisableUserns()
  ensureBwrapUsable(supportsDisableUserns)
  const dir = await mkdtemp(join(tmpdir(), 'lsp-filter-'))
  try {
    const path = join(dir, 'filter')
    await writeFile(path, linuxSocketFilter(), { mode: 0o600 })
    const envArgs = join(dir, 'environment')
    const environment = Object.entries(childEnv).flatMap(([key, value]) => value === undefined ? [] : ['--setenv', key, value])
    await writeFile(envArgs, environment.join('\0') + '\0', { mode: 0o600 })
    const filter = await open(path, 'r')
    try {
      const argsFile = await open(envArgs, 'r')
      try {
        await client.start('/usr/bin/bwrap', bwrapReadOnlyArgs(command, args, supportsDisableUserns, cache), { cwd, env: {}, sandboxFds: [filter.fd, argsFile.fd] })
      } finally { await argsFile.close() }
    } finally { await filter.close() }
  } finally { await rm(dir, { recursive: true, force: true }) }
}

function privateHomes(env: NodeJS.ProcessEnv, scratch: string): Record<string, string> {
  if (process.platform === 'darwin') return {}
  const windows = process.platform === 'win32'
  const config = windows ? env.APPDATA : env.XDG_CONFIG_HOME || (env.HOME ? join(env.HOME, '.config') : undefined)
  return {
    [windows ? 'LOCALAPPDATA' : 'XDG_CACHE_HOME']: scratch,
    ...(config ? { [windows ? 'APPDATA' : 'XDG_CONFIG_HOME']: scratch, GOENV: env.GOENV ?? join(config, 'go', 'env') } : {}),
  }
}

export async function startOnSnapshot(client: LSPClient, server: LSPServerInstance, snapshot: GoSnapshot): Promise<void> {
  if (readOnlySandbox()) return startReadOnly(client, server, snapshot.root, snapshot.scratch, snapshot.env)
  const env = serverEnvironment(server, snapshot.scratch, snapshot.env)
  await client.start(server.config.command, server.config.args ?? [], { cwd: snapshot.root, env: { ...env, TEMP: snapshot.scratch, TMP: snapshot.scratch, ...privateHomes(env, snapshot.scratch) } })
}
