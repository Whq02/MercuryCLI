import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
// @ts-ignore -- untyped .mjs module
import { launcherState, missingRustTarget } from '../release/windowsLauncher.mjs'

const ROOT = resolve(import.meta.dir, '..', '..')
const BUILDER = join(ROOT, 'scripts', 'release', 'windowsLauncher.mjs')
const HOST_TARGET = `${{ darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform as 'darwin' | 'linux' | 'win32']}-${process.arch}`

type HostLauncher = { state: 'built'; path: string } | { state: 'no-cargo'; skip: string }

export function hostLauncher(target: string = HOST_TARGET): HostLauncher {
  const prepared = launcherState(ROOT, target) as { state: 'prepared'; binary: string } | { state: 'absent' | 'stale' }
  if (prepared.state === 'prepared') return { state: 'built', path: prepared.binary }
  const cargo = spawnSync('cargo', ['--version'], { encoding: 'utf8' })
  if (cargo.error || cargo.status !== 0) {
    return { state: 'no-cargo', skip: `no ${target} launcher is prepared from this tree and there is no cargo on PATH to build one, so this host proves nothing about it; install a Rust toolchain (https://rustup.rs), or build it elsewhere with node scripts/release/windowsLauncher.mjs --target ${target}` }
  }
  const missing = missingRustTarget(target) as string | null
  if (missing !== null) throw new Error(`the ${target} launcher cannot be built from this tree: ${missing}`)
  const built = spawnSync('node', [BUILDER, '--target', target], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, CARGO_TERM_COLOR: 'never' } })
  const after = launcherState(ROOT, target) as { state: 'prepared'; binary: string } | { state: 'absent' | 'stale' }
  if (built.status !== 0 || after.state !== 'prepared') {
    throw new Error(`the ${target} launcher did not build (node scripts/release/windowsLauncher.mjs --target ${target}): ${`${built.stdout ?? ''}${built.stderr ?? ''}`.trim().split('\n').slice(-12).join('\n')}`)
  }
  return { state: 'built', path: after.binary }
}
