import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { POLICY_SOURCES } from './launcherTemplates.mjs'

const CRATE = 'native/windows-launcher'
const MACHO_EXECUTE = 2
const ELF_INTERPRETER = 3
const targets = {
  'windows-x64': { triple: 'x86_64-pc-windows-msvc', binary: 'mercury.exe', image: 'pe', machine: 0x8664 },
  'windows-arm64': { triple: 'aarch64-pc-windows-msvc', binary: 'mercury.exe', image: 'pe', machine: 0xaa64 },
  'macos-arm64': { triple: 'aarch64-apple-darwin', binary: 'mercury', image: 'macho', machine: 0x0100000c },
  'macos-x64': { triple: 'x86_64-apple-darwin', binary: 'mercury', image: 'macho', machine: 0x01000007 },
  'linux-x64': { triple: 'x86_64-unknown-linux-musl', binary: 'mercury', image: 'elf', machine: 62 },
  'linux-arm64': { triple: 'aarch64-unknown-linux-musl', binary: 'mercury', image: 'elf', machine: 183 },
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const sources = root => [
  ...['Cargo.toml', 'Cargo.lock', 'build.rs', 'policy.mjs'].map(name => `${CRATE}/${name}`),
  ...readdirSync(join(root, CRATE, 'src')).filter(name => name.endsWith('.rs')).sort().map(name => `${CRATE}/src/${name}`),
  'package.json',
  'scripts/release/windowsLauncher.mjs',
  'scripts/release/launcherTemplates.mjs',
  ...POLICY_SOURCES,
]
const sourceDigest = root => digest(sources(root).map(p => `${p}\n${digest(readFileSync(join(root, p)))}\n`).join(''))

const images = {
  pe(bytes, expected, bad) {
    if (bytes.length < 64 || bytes.toString('ascii', 0, 2) !== 'MZ') bad('not a PE image (missing MZ header)')
    const pe = bytes.readUInt32LE(0x3c)
    if (pe < 64 || pe + 96 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550) bad('invalid PE header')
    const machine = bytes.readUInt16LE(pe + 4)
    if (machine !== expected.machine) bad(`machine 0x${machine.toString(16)} does not match the target`)
    const flags = bytes.readUInt16LE(pe + 22)
    if (!(flags & 2) || (flags & 0x2000)) bad('not an executable image')
    if (bytes.readUInt16LE(pe + 24) !== 0x20b) bad('not a PE32+ image')
    if (bytes.readUInt16LE(pe + 24 + 68) !== 3) bad('not a console subsystem image')
    return machine
  },
  macho(bytes, expected, bad) {
    if (bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf) bad('not a 64-bit Mach-O image')
    const machine = bytes.readUInt32LE(4)
    if (machine !== expected.machine) bad(`cpu type 0x${machine.toString(16)} does not match the target`)
    if (bytes.readUInt32LE(12) !== MACHO_EXECUTE) bad('not an executable Mach-O image')
    return machine
  },
  elf(bytes, expected, bad) {
    if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x7f454c46) bad('not an ELF image')
    if (bytes[4] !== 2 || bytes[5] !== 1) bad('not a 64-bit little-endian ELF image')
    const type = bytes.readUInt16LE(16)
    if (type !== 2 && type !== 3) bad('not an executable ELF image')
    const machine = bytes.readUInt16LE(18)
    if (machine !== expected.machine) bad(`machine ${machine} does not match the target`)
    const headers = Number(bytes.readBigUInt64LE(32))
    const size = bytes.readUInt16LE(54)
    const count = bytes.readUInt16LE(56)
    if (headers + size * count > bytes.length) bad('truncated ELF program headers')
    for (let i = 0; i < count; i++) {
      if (bytes.readUInt32LE(headers + i * size) === ELF_INTERPRETER) bad('dynamically linked: the Linux launcher must be static so it starts on any libc')
    }
    return machine
  },
}

export function checkLauncher(file, target) {
  const expected = targets[target]
  if (!expected) throw new Error(`unknown launcher target: ${target}`)
  const bytes = readFileSync(file)
  const machine = images[expected.image](bytes, expected, reason => { throw new Error(`${file}: ${reason} (${target})`) })
  return { target, machine, bytes: bytes.length, sha256: digest(bytes) }
}

export function launcherState(root, target) {
  const known = targets[target]
  if (!known) throw new Error(`unknown launcher target: ${target}`)
  const dir = join(root, 'release-out', 'launchers', target)
  const binary = join(dir, known.binary)
  if (!existsSync(join(dir, 'build.json')) || !existsSync(binary)) return { state: 'absent' }
  const record = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8'))
  const checked = checkLauncher(binary, target)
  return record.sourceDigest === sourceDigest(root) && record.sha256 === checked.sha256 ? { state: 'prepared', binary } : { state: 'stale' }
}

export function preparedLauncher(root, target) {
  const found = launcherState(root, target)
  if (found.state !== 'prepared') throw new Error(`the ${target} launcher is not built from this tree; run node scripts/release/windowsLauncher.mjs --target ${target}`)
  return found.binary
}

export function missingRustTarget(target) {
  const { triple } = targets[target]
  const libdir = spawnSync('rustc', ['--print', 'target-libdir', '--target', triple], { encoding: 'utf8' })
  if (libdir.status === 0 && existsSync(libdir.stdout.trim())) return null
  return `the Rust toolchain on this machine has no ${triple} target; add it with rustup target add ${triple}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const target = args[args.indexOf('--target') + 1]
  const known = targets[target]
  if (!args.includes('--target') || !known) throw new Error(`use --target with one of ${Object.keys(targets).join(', ')}`)
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const targetDir = resolve(process.env.CARGO_TARGET_DIR ?? join(root, 'release-out', 'launcher-build'))
  const missing = missingRustTarget(target)
  if (missing) throw new Error(`the ${target} launcher cannot be built: ${missing}`)
  const linking = { pe: '-C target-feature=+crt-static', elf: '-C target-feature=+crt-static -C linker=rust-lld', macho: '' }[known.image]
  const flags = `${process.env.RUSTFLAGS ?? ''} ${linking} --remap-path-prefix=${root}=.`
  const built = spawnSync('cargo', [
    ...(args.includes('--cross') ? ['xwin'] : []), 'build', '--locked', '--release',
    '--manifest-path', join(root, CRATE, 'Cargo.toml'),
    '--target', known.triple, '--target-dir', targetDir,
  ], { cwd: root, stdio: 'inherit', env: { ...process.env, RUSTFLAGS: flags } })
  if (built.status !== 0) throw new Error(`the ${target} launcher build failed: ${built.error?.message ?? built.status}`)
  const binary = join(targetDir, known.triple, 'release', known.binary)
  const checked = checkLauncher(binary, target)
  const dir = join(root, 'release-out', 'launchers', target)
  mkdirSync(dir, { recursive: true })
  copyFileSync(binary, join(dir, known.binary))
  chmodSync(join(dir, known.binary), 0o755)
  writeFileSync(join(dir, 'build.json'), JSON.stringify({ ...checked, sourceDigest: sourceDigest(root) }, null, 2) + '\n')
  console.log(`${target}: ${known.binary} (${checked.bytes} bytes, sha256 ${checked.sha256})`)
}
