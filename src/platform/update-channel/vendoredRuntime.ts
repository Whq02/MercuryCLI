import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, win32 as pathWin32 } from 'node:path'

export const RUNTIME_PACK_PATH = 'vendor/node'
export const RUNNER_LICENCES_PATH = 'vendor/runner-licences'

export const NODE_PACK_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win-x64', 'win-arm64'] as const
export type NodePackPlatform = (typeof NODE_PACK_PLATFORMS)[number]

export function nodePackPlatform(platform: string, arch: string): NodePackPlatform | null {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64'
  if (platform === 'linux' && arch === 'x64') return 'linux-x64'
  if (platform === 'linux' && arch === 'arm64') return 'linux-arm64'
  if (platform === 'win32' && arch === 'x64') return 'win-x64'
  if (platform === 'win32' && arch === 'arm64') return 'win-arm64'
  return null
}

export function runtimeBinaryFor(packPlatform: string): string {
  return packPlatform.startsWith('win-') ? 'node.exe' : 'bin/node'
}

export function packMembersFor(packPlatform: string): string[] {
  return [runtimeBinaryFor(packPlatform), 'LICENSE']
}

export interface VendoredRuntimeRecord {
  vendored: true
  path: string
  binary: string
  name: 'node'
  version: string
  platform: NodePackPlatform
  license: string
  archiveSha256: string
  binarySha256: string
  libraries: Array<{ path: string; sha256: string }>
}

export interface AbsentRuntimeRecord {
  vendored: false
  path: string
  remedy: string
}

export type RuntimeRecord = VendoredRuntimeRecord | AbsentRuntimeRecord

const HEX64 = /^[0-9a-f]{64}$/

export function readRuntimeRecord(manifest: unknown): RuntimeRecord | null {
  if (typeof manifest !== 'object' || manifest === null) return null
  const raw = (manifest as { runtime?: unknown }).runtime
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (r.vendored === false) {
    return {
      vendored: false,
      path: typeof r.path === 'string' ? r.path : RUNTIME_PACK_PATH,
      remedy: typeof r.remedy === 'string' ? r.remedy : '',
    }
  }
  if (r.vendored !== true) return null
  const platform = NODE_PACK_PLATFORMS.find(known => known === r.platform) ?? null
  const libraries = r.libraries ?? []
  if (
    platform === null ||
    r.name !== 'node' ||
    typeof r.version !== 'string' ||
    typeof r.path !== 'string' ||
    typeof r.binary !== 'string' ||
    typeof r.archiveSha256 !== 'string' ||
    !HEX64.test(r.archiveSha256) ||
    typeof r.binarySha256 !== 'string' ||
    !HEX64.test(r.binarySha256) ||
    !Array.isArray(libraries) ||
    !libraries.every(library => typeof library?.path === 'string' && /^lib\/[^/\\]+$/.test(library.path) && typeof library.sha256 === 'string' && HEX64.test(library.sha256))
  ) {
    return null
  }
  return {
    vendored: true,
    path: r.path,
    binary: r.binary,
    name: 'node',
    version: r.version,
    platform,
    license: typeof r.license === 'string' ? r.license : '',
    archiveSha256: r.archiveSha256,
    binarySha256: r.binarySha256,
    libraries: libraries.map(({ path, sha256 }: { path: string; sha256: string }) => ({ path, sha256 })),
  }
}

export function lockPathParts(lockPath: string): string[] {
  return lockPath.split('/')
}

export function payloadBinaryPath(payloadDir: string, record: { path: string; binary: string }): string {
  return join(payloadDir, ...lockPathParts(record.path), ...lockPathParts(record.binary))
}

export function standsInsidePayload(payloadDir: string, binaryPath: string): boolean {
  const climb = relative(resolve(payloadDir), resolve(binaryPath))
  return climb !== '' && !climb.startsWith('..') && !isAbsolute(climb)
}

export function vendoredRuntimeBinaryPath(payloadDir: string, record: VendoredRuntimeRecord): string {
  return payloadBinaryPath(payloadDir, record)
}

export type RuntimeCheck =
  | { state: 'ok'; binaryPath: string }
  | { state: 'absent' | 'mismatch'; binaryPath: string; note: string }

export function checkVendoredRuntime(payloadDir: string, record: VendoredRuntimeRecord, opts: { digest?: boolean } = {}): RuntimeCheck {
  const binaryPath = vendoredRuntimeBinaryPath(payloadDir, record)
  let isFile = false
  try {
    isFile = standsInsidePayload(payloadDir, binaryPath) && statSync(binaryPath).isFile()
  } catch {
    isFile = false
  }
  if (!isFile) {
    return { state: 'absent', binaryPath, note: `the manifest declares a vendored node ${record.version} at ${record.path}/${record.binary} but the file is absent` }
  }
  if (opts.digest) {
    const actual = createHash('sha256').update(readFileSync(binaryPath)).digest('hex')
    if (actual !== record.binarySha256) {
      return {
        state: 'mismatch',
        binaryPath,
        note: `the vendored runtime ${record.path}/${record.binary} does not match the manifest record (expected ${record.binarySha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`,
      }
    }
    for (const library of record.libraries) {
      let carried = ''
      try {
        carried = createHash('sha256').update(readFileSync(join(payloadDir, ...lockPathParts(record.path), ...lockPathParts(library.path)))).digest('hex')
      } catch {
        carried = ''
      }
      if (carried !== library.sha256) {
        return { state: 'mismatch', binaryPath, note: `the library ${record.path}/${library.path} the vendored runtime carries does not match the manifest record` }
      }
    }
  }
  return { state: 'ok', binaryPath }
}

export function payloadVendoredRuntime(payloadDir: string): { record: VendoredRuntimeRecord; binaryPath: string } | null {
  const manifestPath = join(payloadDir, 'manifest.json')
  if (!existsSync(manifestPath)) return null
  let manifest: unknown
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    return null
  }
  const record = readRuntimeRecord(manifest)
  if (record === null || !record.vendored) return null
  const check = checkVendoredRuntime(payloadDir, record)
  return check.state === 'ok' ? { record, binaryPath: check.binaryPath } : null
}

function stripExtendedLengthPrefix(path: string): string {
  if (/^\\\\\?\\UNC\\/i.test(path)) return '\\\\' + path.slice(8)
  if (path.startsWith('\\\\?\\')) return path.slice(4)
  return path
}

export function runningBundlePayloadDir(argv1: string | undefined = process.argv[1]): string | null {
  if (!argv1 || !argv1.endsWith('.mjs')) return null
  return process.platform === 'win32' ? pathWin32.dirname(stripExtendedLengthPrefix(argv1)) : dirname(argv1)
}

function sameFile(a: string, b: string, isWindows: boolean): boolean {
  const canon = (p: string): string => {
    let v = p
    try {
      v = realpathSync.native(p)
    } catch {
    }
    return isWindows ? v.toLowerCase() : v
  }
  return canon(a) === canon(b)
}

export interface RunningRuntime {
  source: 'vendored' | 'explicit' | 'system'
  version: string
  vendored: { version: string; binaryPath: string; inUse: boolean } | null
}

export function describeRunningRuntime(facts: {
  payloadDir: string | null
  execPath: string
  execVersion: string
  explicitNode: string | null
  isWindows?: boolean
}): RunningRuntime {
  const isWindows = facts.isWindows ?? process.platform === 'win32'
  const carried = facts.payloadDir === null ? null : payloadVendoredRuntime(facts.payloadDir)
  const vendored =
    carried === null
      ? null
      : { version: carried.record.version, binaryPath: carried.binaryPath, inUse: sameFile(carried.binaryPath, facts.execPath, isWindows) }
  if (vendored?.inUse) return { source: 'vendored', version: facts.execVersion, vendored }
  if (facts.explicitNode && facts.explicitNode.trim() !== '' && sameFile(facts.explicitNode, facts.execPath, isWindows)) {
    return { source: 'explicit', version: facts.execVersion, vendored }
  }
  return { source: 'system', version: facts.execVersion, vendored }
}

export function runtimeLine(rt: RunningRuntime): string {
  const notInUse = rt.vendored && !rt.vendored.inUse ? `vendored node ${rt.vendored.version} present at ${RUNTIME_PACK_PATH}, not in use` : null
  switch (rt.source) {
    case 'vendored':
      return `vendored node ${rt.version} (${RUNTIME_PACK_PATH})`
    case 'explicit':
      return `explicit node ${rt.version} (MERCURY_NODE${notInUse ? `; ${notInUse}` : ''})`
    case 'system':
      return `system node ${rt.version} (${notInUse ?? 'no vendored runtime'})`
  }
}

export function payloadRuntimeLine(payloadDir: string): string {
  const carried = payloadVendoredRuntime(payloadDir)
  if (carried === null) return 'none carried (the launcher runs MERCURY_NODE or a PATH node)'
  return `vendored node ${carried.record.version} (${carried.record.path}/${carried.record.binary}, ${carried.record.platform})`
}
