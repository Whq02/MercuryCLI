import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const DOC_SET = ['README-FIRST.md', 'INSTALLING.md', 'UPDATING.md', 'RELEASE-NOTES.md', 'NOTICES.md', 'LICENSE.md', 'NOTICE', 'TRADEMARKS.md']

export const PORTABLE_POWERSHELL = 'mercury-launch.ps1'
export const UNSIGNED_ARCHIVE_SUFFIX = '-unsigned'

export function unsignedArchiveName(archiveName) {
  const m = /^(.*?)(\.tar\.gz|\.zip)$/.exec(archiveName)
  if (!m) throw new Error(`unsignedArchiveName: ${archiveName} is not an archive name (.tar.gz or .zip)`)
  return `${m[1]}${UNSIGNED_ARCHIVE_SUFFIX}${m[2]}`
}

export const CLI_CHUNK_NAME = /^chunk-[0-9a-f]{16}\.mjs$/

export function cliChunksOf(manifest) {
  const chunks = Array.isArray(manifest.chunks) ? manifest.chunks : []
  for (const chunk of chunks) {
    if (typeof chunk?.file !== 'string' || !CLI_CHUNK_NAME.test(chunk.file) || typeof chunk.sha256 !== 'string') {
      throw new Error(`manifest.json names a chunk that is not one the build writes: ${JSON.stringify(chunk).slice(0, 120)} — run bun run build.ts again`)
    }
  }
  return chunks
}

export const NATIVE_LAUNCHERS = {
  'windows-x64': 'mercury.exe',
  'windows-arm64': 'mercury.exe',
  'macos-arm64': 'mercury-native',
  'macos-x64': 'mercury-native',
  'linux-x64': 'mercury',
  'linux-arm64': 'mercury',
}

export function nativeLauncherFor(target) {
  return NATIVE_LAUNCHERS[target] ?? null
}

export function memberRole(name) {
  if (name === 'mercury.mjs') return 'primary'
  if (CLI_CHUNK_NAME.test(name)) return 'chunk'
  if (name === 'crew-board.mjs') return 'board'
  if (name === 'shell-parent-guard.mjs') return 'shell-guard'
  if (name === 'session-job.mjs') return 'session-job'
  if (name === 'local-engine.mjs') return 'local-engine'
  if (name === 'manifest.json') return 'manifest'
  if (name === 'mercury' || name === 'mercury.cmd' || name === 'mercury.exe' || name === 'mercury-native') return 'launcher'
  if (name === PORTABLE_POWERSHELL) return 'launcher-ps'
  if (name === 'install.sh' || name === 'install.ps1') return 'installer'
  if (name === 'splash.mjs') return 'splash'
  if (name === 'splash-core.mjs') return 'splash-core'
  if (name === 'verify-artifact.mjs') return 'verifier'
  if (name === 'mercury-vscode.vsix') return 'vsix'
  if (name === 'vendor') return 'vendor-tree'
  if (DOC_SET.includes(name)) return 'doc'
  return 'unknown'
}

export const launcherFor = target => (target.startsWith('windows-') ? 'mercury.cmd' : 'mercury')

const sha256File = path => createHash('sha256').update(readFileSync(path)).digest('hex')

const memberDigest = path => (lstatSync(path).isSymbolicLink() ? `symlink ${createHash('sha256').update(readlinkSync(path)).digest('hex')}` : sha256File(path))

export function walkPayloadFiles(dir, base = '') {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const rel = base ? `${base}/${name}` : name
    if (/[\u0000-\u001f\u007f]/.test(name)) {
      throw new Error(`a name in the payload holds a control character, so the digest cannot tell its files apart: ${JSON.stringify(rel).slice(0, 120)}`)
    }
    if (lstatSync(full).isDirectory()) out.push(...walkPayloadFiles(full, rel))
    else out.push({ path: rel, bytes: lstatSync(full).size })
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export function payloadDigestOf(dir) {
  const h = createHash('sha256')
  for (const f of walkPayloadFiles(dir)) {
    if (f.path === 'manifest.json') continue
    h.update(`${f.path}\n${memberDigest(join(dir, f.path))}\n`)
  }
  return h.digest('hex')
}

export function releaseLayoutSection(stagedDir, target) {
  const members = []
  const compatibility = []
  for (const name of readdirSync(stagedDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const full = join(stagedDir, name)
    const role = memberRole(name)
    if (name === 'manifest.json') continue
    if (statSync(full).isDirectory()) {
      members.push({ path: name, role, treeDigest: payloadDigestOf(full) })
    } else {
      const entry = { path: name, role, bytes: statSync(full).size, sha256: sha256File(full) }
      members.push(entry)
    }
  }
  const primary = members.find(m => m.role === 'primary')
  if (!primary) throw new Error('releaseLayoutSection: staged payload has no primary bundle')
  return {
    schema: 1,
    floorVersion: "1.0.0-beta.1",
    primary: { path: primary.path, bytes: primary.bytes, sha256: primary.sha256 },
    compatibility,
    launcher: launcherFor(target),
    payloadDigest: payloadDigestOf(stagedDir),
    manifestMember: { path: 'manifest.json', role: 'manifest' },
    members,
  }
}
