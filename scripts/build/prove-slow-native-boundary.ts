#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { RUNTIME_PACK_PATH, nodePackPlatform, runtimeBinaryFor } from '../../src/platform/update-channel/vendoredRuntime.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { buildNativeFacade, NATIVE_WORKSPACE_MANIFEST, nativeToolVersion, runInNativeWorkspace } from '../vendor/nativeCargo.ts'
import { skipProof } from '../lib/captureDriver.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const PACK_CRATES = ['mercury_voice', 'mercury_desktop', 'mercury_embed', 'mercury_whisper']
const DOOR_FIX = 'native/crates/boundary-macros/src/lib.rs (the #[export] attribute) or native/crates/boundary/src/lib.rs (caught, Guarded)'

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 600)}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
function finish(): never {
  console.log(failures === 0 ? '\nprove-native-boundary: green' : `\nprove-native-boundary: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

const cargo = nativeToolVersion('cargo')
if (cargo === null) {
  skipProof('native-boundary', 'no cargo on PATH: the boundary is proved on a library this row builds, so this host proves nothing here; install a Rust toolchain (https://rustup.rs) to run it')
}
console.log(`cargo: ${cargo}`)

console.log('§1 a pack exports through the door alone')
const meta = runInNativeWorkspace('cargo', ['metadata', '--locked', '--no-deps', '--format-version', '1', '--manifest-path', NATIVE_WORKSPACE_MANIFEST], { capture: true })
check('cargo metadata --locked reads the workspace', meta.status === 0, meta.stderr.trim().split('\n').slice(-3).join(' | '), 'native/Cargo.toml and native/Cargo.lock')
if (meta.status !== 0) finish()
const packages = (JSON.parse(meta.stdout) as { packages: Array<{ name: string; dependencies: Array<{ name: string }> }> }).packages
for (const name of PACK_CRATES) {
  const needs = packages.find(p => p.name === name)?.dependencies.map(d => d.name) ?? []
  check(
    `${name} depends on mercury_boundary and not on napi-derive, so a bare #[napi] does not compile in it`,
    needs.includes('mercury_boundary') && !needs.includes('napi-derive'),
    `its dependencies: ${needs.join(', ') || 'none read'}`,
    `native/${name.replace('mercury_', '')}/Cargo.toml names mercury_boundary where it names napi-derive, and its sources write #[export] where they write #[napi]`,
  )
}

console.log('§2 a planted panic becomes that call\'s error, and names where it was raised')
const built = buildNativeFacade({ features: ['tty', 'probe'], capture: true })
check('the facade builds with its probe feature', built.ok, built.ok ? '' : `${built.why} · ${built.stderr.trim().split('\n').slice(-6).join(' | ')}`, 'native/crates/napi/src/probe.rs')
if (!built.ok) finish()
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'native-boundary-')))
const library = join(scratch, 'probe.node')
copyFileSync(built.file, library)

const host = nodePackPlatform(process.platform, process.arch)
const packaged = host && join(ROOT, RUNTIME_PACK_PATH, 'extracted', host, runtimeBinaryFor(host))
const script = [
  'const m = { exports: {} }',
  'process.dlopen(m, process.argv[1])',
  'const say = (key, value) => console.log(JSON.stringify([key, value]))',
  "say('namespaces', Object.keys(m.exports).sort())",
  "try { m.exports.probe.panics(); say('call', 'returned') } catch (error) { say('call', String(error && error.message)) }",
  "m.exports.probe.panicsLater().then(() => say('task', 'resolved'), error => say('task', String(error && error.message))).then(() => { m.exports.probe.panicsOutside(); say('alive', m.exports.packs()) })",
].join('\n')
const exe = packaged && existsSync(packaged) ? packaged : nodeBinPath()
const child = spawnSync(exe, ['-e', script, library], { encoding: 'utf8', timeout: 60_000 })
const said = new Map<string, unknown>()
for (const line of (child.stdout ?? '').split('\n')) {
  if (!line.startsWith('[')) continue
  const [key, value] = JSON.parse(line) as [string, unknown]
  said.set(key, value)
}
const stderr = child.stderr ?? ''
const place = /^native panic at (.+):(\d+):\d+: (.*?) at line (\d+)(?: under the door at line (\d+))?$/
const placed = (key: string, words: string, underDoor: boolean): boolean => {
  const match = place.exec(String(said.get(key) ?? ''))
  if (match === null || match[3] !== words || (match[5] !== undefined) !== underDoor) return false
  const file = match[1]!.split('\\').join('/')
  const below = match[5] === undefined || Number(match[2]) > Number(match[5])
  return !file.startsWith('/') && !/^[A-Za-z]:/.test(file) && file.endsWith('crates/napi/src/probe.rs') && match[2] === match[4] && below
}
check('the process outlives all three planted panics', child.status === 0 && Array.isArray(said.get('alive')), `${exe}: status ${String(child.status)} signal ${String(child.signal)} · ${stderr.trim().split('\n').slice(-2).join(' | ')}`, DOOR_FIX)
check('a panic in a call is thrown as that call\'s error, with the file and the line the panic itself is on, below the line of its door, from the workspace root', placed('call', 'planted in a call', true), `the call said: ${JSON.stringify(said.get('call'))}`, DOOR_FIX)
check('a panic in a task rejects that task\'s promise, with its place', placed('task', 'planted in a task', false), `the task said: ${JSON.stringify(said.get('task'))}`, DOOR_FIX)
check('neither is written to the terminal', !stderr.includes('planted in a call') && !stderr.includes('planted in a task'), stderr.trim().slice(0, 300), DOOR_FIX)
check('a panic on a thread outside the boundary still reaches the hook that was there', stderr.includes('planted on another thread'), stderr.trim().slice(0, 300), DOOR_FIX)

removeScratch(scratch)
finish()
