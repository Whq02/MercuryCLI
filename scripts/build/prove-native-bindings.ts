#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { builtNativeManifest, builtNativePackDir, nativePackNotExpected } from '../lib/nativePackFixture.ts'
import { NATIVE_BINDINGS_COMMAND, NATIVE_BINDINGS_FILE, NATIVE_BINDINGS_SYSTEM, NATIVE_EXPORTS_FILE, nativeNamesDrift, type NativeExportNames } from '../vendor/nativeBindings.ts'
import { nativeToolVersion } from '../vendor/nativeCargo.ts'
import { NATIVE_BUILD_COMMAND, NATIVE_PACKS } from '../../src/platform/native/pack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const CHECK_COMMAND = 'bun run scripts/vendor/build-native.ts --check-bindings'
const DRIFT_FIX = 'nativeNamesDrift in scripts/vendor/nativeBindings.ts'

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 700)}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
function finish(): never {
  console.log(failures === 0 ? '\nprove-native-bindings: green' : `\nprove-native-bindings: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

console.log('§1 a build whose names moved is named, pack by pack')
const held: NativeExportNames = { tty: ['a'], embed: ['b', 'c'], desktop: ['d'], voice: ['e'], whisper: ['f'] }
let moved = nativeNamesDrift(held, { tty: ['a'], embed: ['c', 'b'], desktop: ['d'], voice: ['e'], whisper: ['f'] })
check('the same names in another order are no drift', moved.length === 0, moved.join(' | '), DRIFT_FIX)
moved = nativeNamesDrift(held, { tty: ['a'], embed: ['b', 'g'], desktop: ['d'], voice: ['e'], whisper: ['f'] })
check('a name the build gained and a name it lost are both named, under their pack', moved.join(' | ') === 'embed: built and not held g · held and not built c', moved.join(' | '), DRIFT_FIX)
moved = nativeNamesDrift(held, { tty: ['a'], embed: ['b', 'c'] })
check('a pack this build does not hold is not compared', moved.length === 0, moved.join(' | '), DRIFT_FIX)

console.log(`§2 the two generated files are what this build generates, by the generator's own check (${CHECK_COMMAND})`)
const manifest = builtNativeManifest()
if (manifest === null) {
  const excused = nativePackNotExpected(nativeToolVersion('cargo') !== null)
  if (excused !== null) {
    console.log(`  [SKIP] no native pack stands at ${builtNativePackDir()} and ${excused.because}: the generated files are compared with a build, so the rest proves nothing here`)
    finish()
  }
  check('a native pack stands in this checkout', false, `${builtNativePackDir()} holds no readable manifest`, `build it: ${NATIVE_BUILD_COMMAND}`)
  finish()
}
const run = spawnSync(process.execPath, ['run', 'scripts/vendor/build-native.ts', '--check-bindings'], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 })
const said = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim()
check('the generator finds no drift and ends 0', run.status === 0, `exit ${String(run.status)}: ${said}`, said.includes('STALE') ? NATIVE_BUILD_COMMAND : NATIVE_BINDINGS_COMMAND)
check(`${NATIVE_EXPORTS_FILE} holds the names this build exports`, said.includes(`SAME ${NATIVE_EXPORTS_FILE}`), said, NATIVE_BINDINGS_COMMAND)
if (process.platform === NATIVE_BINDINGS_SYSTEM && NATIVE_PACKS.every(pack => manifest.packs[pack] !== undefined)) {
  check(`${NATIVE_BINDINGS_FILE} is this build's declarations, byte for byte`, said.includes(`SAME ${NATIVE_BINDINGS_FILE}`), said, NATIVE_BINDINGS_COMMAND)
} else {
  check(`${NATIVE_BINDINGS_FILE} is said not to be compared on a build that is not ${NATIVE_BINDINGS_SYSTEM}'s five packs`, said.includes(`${NATIVE_BINDINGS_FILE} is not compared here`), said, 'checkBindings in scripts/vendor/build-native.ts')
}

finish()
