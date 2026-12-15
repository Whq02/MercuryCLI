import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DOC_SET = ['README-FIRST.md', 'INSTALLING.md', 'UPDATING.md', 'RELEASE-NOTES.md', 'NOTICES.md', 'LICENSE.md', 'NOTICE', 'TRADEMARKS.md']

export const PORTABLE_POWERSHELL = 'mercury-launch.ps1'
export const UNSIGNED_ARCHIVE_SUFFIX = '-unsigned'

export function unsignedArchiveName(archiveName) {
  const m = /^(.*?)(\.tar\.gz|\.zip)$/.exec(archiveName)
  if (!m) throw new Error(`unsignedArchiveName: ${archiveName} is not an archive name (.tar.gz or .zip)`)
  return `${m[1]}${UNSIGNED_ARCHIVE_SUFFIX}${m[2]}`
}

export function readCompatFloor() {
  const here = dirname(fileURLToPath(import.meta.url))
  return JSON.parse(readFileSync(join(here, 'compat-floor.json'), 'utf8'))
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

export function topAllowlist(target, floor, chunks = []) {
  const isWin = target.startsWith('windows-')
  const members = [
    'mercury.mjs',
    ...chunks,
    'crew-board.mjs',
    'shell-parent-guard.mjs',
    ...(isWin ? ['session-job.mjs'] : []),
    'local-engine.mjs',
    'manifest.json',
    'vendor',
    'splash.mjs',
    'splash-core.mjs',
    'verify-artifact.mjs',
    'mercury-vscode.vsix',
    ...DOC_SET,
    ...(isWin ? ['mercury.exe', 'mercury.cmd', PORTABLE_POWERSHELL, 'install.ps1'] : ['mercury', 'install.sh']),
    ...(target.startsWith('macos-') ? ['mercury-native'] : []),
  ]
  return members.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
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

export function releaseLayoutSection(stagedDir, target, floor) {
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
    floorVersion: floor.floorVersion,
    primary: { path: primary.path, bytes: primary.bytes, sha256: primary.sha256 },
    compatibility,
    launcher: launcherFor(target),
    payloadDigest: payloadDigestOf(stagedDir),
    manifestMember: { path: 'manifest.json', role: 'manifest' },
    members,
  }
}

function readVendorLock(name) {
  const here = dirname(fileURLToPath(import.meta.url))
  return JSON.parse(readFileSync(join(here, '..', '..', 'vendor', `${name}.lock.json`), 'utf8'))
}

const BASH_PACK_PLATFORM = { 'macos-arm64': 'darwin-arm64', 'macos-x64': 'darwin-x64', 'linux-arm64': 'linux-arm64', 'linux-x64': 'linux-x64' }

const PACK_RECORD_FILE = '.vendor-manifest.json'

export function vendorPackTreeDigest(dir) {
  const lines = []
  const walk = at => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = join(at, entry.name)
      const rel = relative(dir, full).split(sep).join('/')
      if (rel === PACK_RECORD_FILE) continue
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) lines.push(`${rel} ${sha256File(full)}`)
    }
  }
  walk(dir)
  return { fileCount: lines.length, treeDigest: createHash('sha256').update(lines.join('\n')).digest('hex') }
}

const sameValue = (a, b) => {
  const ordered = value => JSON.stringify(value, (_key, inner) => (inner !== null && typeof inner === 'object' && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) : inner))
  return ordered(a) === ordered(b)
}

function windowsBashPack(target, platform) {
  const lock = readVendorLock('bash')
  const entry = lock.platforms[platform]
  const msys2 = lock.msys2
  if (entry === undefined || entry.kind !== 'msys2' || msys2 === undefined) return []
  const licenceFiles = [...new Set(msys2.packages.flatMap(pinned => pinned.licenseFiles))].sort()
  const programs = msys2.programs.map(name => `${msys2.programsDir}/${name}.exe`)
  return [
    {
      name: lock.name,
      version: lock.version,
      platform,
      binary: entry.binary,
      degradation: 'shell-bash',
      manifestKey: 'bash',
      dir: `vendor/bash/${platform}`,
      files: [...new Set([entry.binary, entry.runtime, PACK_RECORD_FILE, 'NOTICES.json', lock.sourceNote, ...licenceFiles, ...Object.keys(msys2.files), ...programs])],
      tree: true,
      record: {
        source: 'msys2-packages',
        bashVersion: msys2.bashVersion,
        target: entry.target,
        emulated: entry.emulated === true,
        runtime: entry.runtime,
        runtimeVersion: msys2.runtimeVersion,
        databaseSha256: msys2.database.sha256,
        packages: msys2.packages.map(pinned => ({ name: pinned.name, version: pinned.version, file: pinned.file, sha256: pinned.sha256, license: pinned.license, sourceFile: pinned.source.file, sourceSha256: pinned.source.sha256 })),
      },
      carries: 'the bash Mercury ships for a Windows machine with no bash 5 of its own, with the programs a command names beside it',
      prepare: `bun run scripts/vendor/fetch-bash-win.ts --target ${target}`,
    },
  ]
}

export function bundledVendorPacks(target) {
  if (!target.startsWith('windows-')) {
    const platform = BASH_PACK_PLATFORM[target]
    const lock = readVendorLock('bash')
    if (platform === undefined || lock.platforms[platform] === undefined) return []
    return [
      {
        name: lock.name,
        version: lock.version,
        platform,
        binary: 'bash',
        degradation: 'shell-bash',
        manifestKey: 'bash',
        dir: `vendor/bash/${platform}`,
        files: ['bash', '.vendor-manifest.json', ...lock.licenseFiles, lock.sourceNote, ...(platform.startsWith('linux-') ? [lock.linuxBuilder.libc.licenseFile] : [])],
        ...(platform.startsWith('linux-') ? { record: { builder: lock.linuxBuilder.image } } : {}),
        tree: true,
        carries: 'the bash Mercury ships, the shell the Bash tool runs',
        prepare: `bun run scripts/vendor/build-bash.ts --target ${target}`,
      },
    ]
  }
  const platform = target === 'windows-arm64' ? 'win-arm64' : 'win-x64'
  const lock = readVendorLock('brush')
  const entry = lock.platforms[platform]
  return [
    ...windowsBashPack(target, platform),
    {
      name: lock.name,
      version: lock.version,
      platform,
      binary: 'brush.exe',
      degradation: 'shell-engine',
      manifestKey: 'shellEngine',
      dir: `vendor/brush/${platform}`,
      files: ['brush.exe', '.vendor-manifest.json', 'NOTICES.json', `licenses/${entry.crate}-${entry.crateVersion}/LICENSE`],
    },
  ]
}

export function checkBundledVendorPacks(payloadDir, target) {
  const findings = []
  const platform = { 'macos-arm64': 'darwin-arm64', 'macos-x64': 'darwin-x64', 'linux-arm64': 'linux-arm64', 'linux-x64': 'linux-x64', 'windows-arm64': 'win32-arm64', 'windows-x64': 'win32-x64' }[target]
  const nativePath = `vendor/native/${platform}`
  const nativeDir = join(payloadDir, ...nativePath.split('/'))
  try {
    const manifest = JSON.parse(readFileSync(join(payloadDir, 'manifest.json'), 'utf8'))
    const shipped = manifest.onDeviceTranscriber
    if (!shipped?.vendored || shipped.platform !== platform || shipped.path !== nativePath || manifest.degraded?.includes('on-device-transcriber')) findings.push(`${target} must carry its on-device transcriber in the archive manifest`)
    const record = JSON.parse(readFileSync(join(nativeDir, '.vendor-manifest.json'), 'utf8'))
    const whisper = record.packs?.whisper
    const entry = (record.files ?? []).find(file => Array.isArray(file.packs) && file.packs.includes('whisper'))
    if (record.name !== 'mercury-native' || record.platform !== platform || !entry || !whisper?.version || whisper.engine?.name !== 'whisper.cpp') findings.push(`${nativePath} carries an invalid pack record`)
    if (record.stamp !== manifest.version) findings.push(`${nativePath} is stamped ${record.stamp || 'with no version'}, and the archive is ${manifest.version}`)
    for (const file of record.files ?? []) {
      if (sha256File(join(nativeDir, file.file)) !== file.sha256) findings.push(`${nativePath}/${file.file} does not match the pack record`)
    }
    if (entry && (entry.sha256 !== shipped?.addonSha256 || shipped?.addon !== entry.file || shipped?.version !== whisper?.version)) findings.push(`${nativePath}/${entry.file} does not match the pack and archive records`)
    for (const file of ['NOTICES.json', `licenses/whisper.cpp-${whisper?.engine?.version}/LICENSE`]) {
      if (!existsSync(join(nativeDir, ...file.split('/')))) findings.push(`${nativePath}/${file} is missing`)
    }
    if (!Array.isArray(record.crates) || record.crates.length === 0) findings.push(`${nativePath} carries no crate licence inventory`)
    for (const crate of record.crates ?? []) {
      if (crate.name.startsWith('mercury_')) continue
      const licence = join(nativeDir, 'licenses', `${crate.name}-${crate.version}`)
      if (!existsSync(licence) && !existsSync(`${licence}.txt`)) findings.push(`${nativePath} is missing the licence for ${crate.name} ${crate.version}`)
    }
  } catch (error) {
    findings.push(`${nativePath}: the required on-device transcriber pack could not be verified (${error instanceof Error ? error.message : String(error)})`)
  }
  const packs = bundledVendorPacks(target)
  for (const pack of packs) {
    const dir = join(payloadDir, ...pack.dir.split('/'))
    for (const file of pack.files) {
      if (!existsSync(join(dir, ...file.split('/')))) findings.push(`${pack.dir}/${file} is missing`)
    }
    const recordPath = join(dir, '.vendor-manifest.json')
    if (!existsSync(recordPath)) continue
    let record
    try {
      record = JSON.parse(readFileSync(recordPath, 'utf8'))
    } catch (e) {
      findings.push(`${pack.dir}/.vendor-manifest.json does not parse: ${e instanceof Error ? e.message : String(e)}`)
      continue
    }
    if (record.platform !== pack.platform) findings.push(`${pack.dir}/.vendor-manifest.json names the platform ${record.platform}; the archive ships ${pack.platform}`)
    if (record.version !== pack.version) findings.push(`${pack.dir}/.vendor-manifest.json names ${pack.name} ${record.version}; the lock pins ${pack.version}`)
    if (record.binary !== pack.binary) findings.push(`${pack.dir}/.vendor-manifest.json names the binary ${record.binary}; the archive ships ${pack.binary}`)
    const binaryPath = join(dir, pack.binary)
    if (existsSync(binaryPath)) {
      const digest = sha256File(binaryPath)
      if (digest !== record.binarySha256) findings.push(`${pack.dir}/${pack.binary} does not match its record's sha256 (the record says ${String(record.binarySha256).slice(0, 12)}…, the bytes hash to ${digest.slice(0, 12)}…)`)
    }
    for (const [field, pinned] of Object.entries(pack.record ?? {})) {
      if (field === 'builder' && pack.name === 'bash' && pack.platform.startsWith('linux-')) {
        const legacyDockerOk = record.builder === undefined && typeof record.toolchain === 'string' && record.toolchain.includes(pinned)
        if (record.builder !== pinned && !legacyDockerOk) {
          findings.push(`${pack.dir}/${PACK_RECORD_FILE} was not built with the pinned Docker builder image ${pinned} (got ${String(record.builder ?? record.toolchain ?? 'unknown')}) — build the release pack with Docker: ${pack.prepare} --force`)
        }
        continue
      }
      if (!sameValue(record[field], pinned)) findings.push(`${pack.dir}/${PACK_RECORD_FILE} names another ${field} than vendor/${pack.name}.lock.json pins`)
    }
    if (pack.tree === true) {
      const tree = vendorPackTreeDigest(dir)
      if (tree.fileCount !== record.fileCount || tree.treeDigest !== record.treeDigest) {
        findings.push(`${pack.dir} does not hold the files its record counts (the record says ${String(record.fileCount)} files with the tree digest ${String(record.treeDigest).slice(0, 12)}…, the folder holds ${tree.fileCount} that hash to ${tree.treeDigest.slice(0, 12)}…)`)
      }
    }
  }
  return { ok: findings.length === 0, findings, packs }
}

export function checkJsonQueryPack(payloadDir) {
  const here = dirname(fileURLToPath(import.meta.url))
  const lock = JSON.parse(readFileSync(join(here, '../../vendor/json-query.lock.json'), 'utf8'))
  const findings = []
  const dir = 'vendor/json-query'
  try {
    const manifest = JSON.parse(readFileSync(join(payloadDir, 'manifest.json'), 'utf8'))
    const shipped = manifest.jsonQuery
    if (shipped?.vendored !== true || shipped.path !== dir || shipped.version !== lock.version || manifest.degraded?.includes('json-query')) findings.push('the archive must carry its JSON query engine')
    const record = JSON.parse(readFileSync(join(payloadDir, dir, '.vendor-manifest.json'), 'utf8'))
    if (record.version !== lock.version || JSON.stringify(record.abi) !== JSON.stringify(lock.abi) || JSON.stringify(record.files) !== JSON.stringify(lock.files)) findings.push('the JSON query engine record differs from its lock')
    for (const script of ['jsonQueryProcess.mjs', 'jsonQueryWorker.mjs']) {
      if (!existsSync(join(payloadDir, dir, script))) findings.push(`${dir}/${script} is missing`)
    }
    for (const file of lock.files) {
      const named = join(payloadDir, dir, file.path)
      if (!existsSync(named) || sha256File(named) !== file.sha256) findings.push(`${dir}/${file.path} is missing or differs from its pinned sha256`)
    }
  } catch (error) {
    findings.push(`the JSON query engine could not be verified: ${error instanceof Error ? error.message : String(error)}`)
  }
  return { ok: findings.length === 0, findings, version: lock.version, dir }
}
