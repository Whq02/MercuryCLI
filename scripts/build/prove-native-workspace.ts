#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const WORKSPACE = join(ROOT, 'native')
const MANIFEST = join(ROOT, 'native', 'Cargo.toml')
const LOCK = join(ROOT, 'native', 'Cargo.lock')
const LAUNCHER = join(ROOT, 'native', 'windows-launcher', 'Cargo.toml')
const PACKS = ['mercury_voice', 'mercury_desktop', 'mercury_embed', 'mercury_whisper']

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 600)}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
const finish = (): never => {
  console.log(failures === 0 ? '\nprove-native-workspace: ALL LAWS HOLD' : `\nprove-native-workspace: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
const cargoRun = (args: string[]) => spawnSync('cargo', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, CARGO_TERM_COLOR: 'never' } })
const tail = (text: string | null): string => (text ?? '').trim().split('\n').slice(-6).join(' | ')

const version = spawnSync('cargo', ['--version'], { encoding: 'utf8' })
if (version.error || version.status !== 0) {
  console.log('  [SKIP] no cargo on PATH: only cargo reads the workspace, so this host proves nothing here; install a Rust toolchain (https://rustup.rs) to run it')
  process.exit(0)
}
console.log(`cargo: ${version.stdout.trim()}`)
const host = /host:\s*(\S+)/.exec(spawnSync('rustc', ['-vV'], { encoding: 'utf8' }).stdout ?? '')?.[1]

console.log('§1 cargo reads one workspace at native/, the four packs its members')
const meta = cargoRun(['metadata', '--locked', '--format-version', '1', '--manifest-path', MANIFEST, ...(host ? ['--filter-platform', host] : [])])
check('cargo metadata --locked reads native/Cargo.toml', meta.status === 0, tail(meta.stderr), 'native/Cargo.toml must declare the [workspace], and native/Cargo.lock must hold what cargo resolves for it; after a manifest change commit the lock cargo writes (cargo metadata --manifest-path native/Cargo.toml)')
if (meta.status !== 0) finish()
const data = JSON.parse(meta.stdout) as { workspace_root: string; workspace_members: string[]; packages: Array<{ id: string; name: string; manifest_path: string }> }
check('the workspace root is native/', resolve(data.workspace_root) === resolve(WORKSPACE), data.workspace_root, 'the [workspace] table belongs in native/Cargo.toml and nowhere above it')
const members = data.packages.filter(p => data.workspace_members.includes(p.id))
for (const name of PACKS) {
  check(`${name} is a member`, members.some(p => p.name === name), members.map(p => p.name).join(', '), `list the pack's directory in the members of native/Cargo.toml`)
}
const warnings = (meta.stderr ?? '').split('\n').filter(line => line.startsWith('warning:'))
check('cargo reads the workspace without a warning', warnings.length === 0, warnings.join(' | '), 'cargo ignores a member\'s [profile] and names other manifest faults here: the one profile sits in native/Cargo.toml')

console.log('§2 one lock')
check('native/Cargo.lock is committed beside the root manifest', existsSync(LOCK), '', 'commit the native/Cargo.lock cargo writes')
const ownLocks = members.map(p => join(dirname(p.manifest_path), 'Cargo.lock')).filter(path => existsSync(path))
check('no member carries a lock of its own', ownLocks.length === 0, ownLocks.map(path => relative(ROOT, path)).join(', '), 'delete the listed Cargo.lock: a member builds from native/Cargo.lock alone')

console.log('§3 the Windows launcher stays its own crate')
const launcher = cargoRun(['metadata', '--locked', '--format-version', '1', '--manifest-path', LAUNCHER])
const launcherRoot = launcher.status === 0 ? (JSON.parse(launcher.stdout) as { workspace_root: string }).workspace_root : ''
check('native/windows-launcher resolves as its own root with its own lock', launcher.status === 0 && resolve(launcherRoot) === resolve(dirname(LAUNCHER)), launcher.status === 0 ? launcherRoot : tail(launcher.stderr), 'keep "windows-launcher" in the exclude list of native/Cargo.toml: its release profile sets panic = "abort", which no member of the workspace can set apart from the others')

finish()
