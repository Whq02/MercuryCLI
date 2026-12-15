import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const CRATE = 'native/windows-launcher'
const targets = {
  'windows-x64': { triple: 'x86_64-pc-windows-msvc', binary: 'mercury.exe', image: 'pe' },
  'windows-arm64': { triple: 'aarch64-pc-windows-msvc', binary: 'mercury.exe', image: 'pe' },
  'macos-arm64': { triple: 'aarch64-apple-darwin', binary: 'mercury', image: 'macho' },
  'macos-x64': { triple: 'x86_64-apple-darwin', binary: 'mercury', image: 'macho' },
  'linux-x64': { triple: 'x86_64-unknown-linux-musl', binary: 'mercury', image: 'elf' },
  'linux-arm64': { triple: 'aarch64-unknown-linux-musl', binary: 'mercury', image: 'elf' },
}

export function preparedLauncher(root, target) {
  return join(root, 'release-out', 'launchers', target, targets[target].binary)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const target = args[args.indexOf('--target') + 1]
  const known = targets[target]
  if (!args.includes('--target') || !known) throw new Error(`use --target with one of ${Object.keys(targets).join(', ')}`)
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const targetDir = resolve(process.env.CARGO_TARGET_DIR ?? join(root, 'release-out', 'launcher-build'))
  const linking = { pe: '-C target-feature=+crt-static', elf: '-C target-feature=+crt-static -C linker=rust-lld', macho: '' }[known.image]
  const flags = `${process.env.RUSTFLAGS ?? ''} ${linking} --remap-path-prefix=${root}=.`
  const built = spawnSync('cargo', [
    ...(args.includes('--cross') ? ['xwin'] : []), 'build', '--locked', '--release',
    '--manifest-path', join(root, CRATE, 'Cargo.toml'),
    '--target', known.triple, '--target-dir', targetDir,
  ], { cwd: root, stdio: 'inherit', env: { ...process.env, RUSTFLAGS: flags } })
  if (built.status !== 0) throw new Error(`the ${target} launcher build failed: ${built.error?.message ?? built.status}`)
  const binary = join(targetDir, known.triple, 'release', known.binary)
  const dir = join(root, 'release-out', 'launchers', target)
  mkdirSync(dir, { recursive: true })
  copyFileSync(binary, join(dir, known.binary))
  chmodSync(join(dir, known.binary), 0o755)
}
