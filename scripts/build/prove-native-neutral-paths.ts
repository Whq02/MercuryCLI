#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { builtNativeManifest, builtNativePackDir, nativePackNotExpected } from '../lib/nativePackFixture.ts'
import { machinePathsIn, NATIVE_WORKSPACE_MANIFEST, nativeToolVersion, runInNativeWorkspace } from '../vendor/nativeCargo.ts'
import { NATIVE_BUILD_COMMAND } from '../../src/platform/native/pack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const COUNT_FIX = 'machinePathsIn in scripts/vendor/nativeCargo.ts'
const MAP_FIX = `sourcePathMaps (the C and C++ prefix map) or pathNeutralEnv (the Rust remap) in scripts/vendor/nativeCargo.ts, or the install name in native/crates/napi/build.rs; then ${NATIVE_BUILD_COMMAND} --force`

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 700)}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
function finish(): never {
  console.log(failures === 0 ? '\nprove-native-neutral-paths: green' : `\nprove-native-neutral-paths: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
const bytesOf = (...strings: string[]): Uint8Array => new Uint8Array(Buffer.from(strings.join('\0')))

console.log('§1 a string that names a folder of the machine that built a file is counted, and no other')
const outDir = 'release/build/whisper-rs-sys-0123456789abcdef/out/whisper.cpp/src/whisper.cpp'
const laterOutDir = 'release/build/whisper-rs-sys/0123456789abcdef/out/whisper.cpp/src/whisper.cpp'
let named = machinePathsIn(bytesOf(`/work/checkout/native/target/${outDir}`, `C:\\a\\mercury\\native\\target\\release\\build\\whisper-rs-sys-0123456789abcdef\\out\\whisper.cpp\\src\\whisper.cpp`), [])
check('a build script\'s own folder under an absolute root is counted, written either way round', named.length === 2, named.join(' | '), COUNT_FIX)
named = machinePathsIn(bytesOf(`/home/someone/target/${laterOutDir}`, `C:\\a\\mercury\\native\\target\\release\\build\\whisper-rs-sys\\0123456789abcdef\\out\\whisper.cpp\\src\\whisper.cpp`), [])
check('so is the folder a later cargo gives a build script, the crate\'s name and its hash as two folders', named.length === 2, `${named.length} of 2 counted: ${named.join(' | ')}`, COUNT_FIX)
named = machinePathsIn(bytesOf('/home/someone/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/napi-3.14.2/src/error.rs', '/home/someone/.rustup/toolchains/stable/lib/rustlib/src/rust/library/core/src/panicking.rs'), [])
check('a crate\'s source in a home folder and the toolchain\'s own are counted', named.length === 2, named.join(' | '), COUNT_FIX)
named = machinePathsIn(bytesOf(`target/${outDir}`, `target/${laterOutDir}`, 'registry/index.crates.io-1949cf8c6b5b557f/napi-3.14.2/src/error.rs', 'rust/library/core/src/panicking.rs', './native/voice/src/lib.rs', '/usr/lib/libSystem.B.dylib', '/System/Library/Frameworks/CoreAudio.framework/Versions/A/CoreAudio', '/proc/cpuinfo'), [])
check('the same places once they are remapped, and a path every machine has, are not', named.length === 0, named.join(' | '), COUNT_FIX)
named = machinePathsIn(bytesOf('in /srv/build-17/checkout/native/whisper/src/lib.rs at line 3', '/srv/elsewhere/file.c'), ['/srv/build-17/checkout'])
check('a string that holds a folder it is asked about is counted, and its neighbour is not', named.length === 1 && named[0]!.includes('/srv/build-17/checkout'), named.join(' | '), COUNT_FIX)

console.log('§2 the built files name no folder of the machine that built them')
const manifest = builtNativeManifest()
const cargo = nativeToolVersion('cargo')
if (manifest === null) {
  const excused = nativePackNotExpected(cargo !== null)
  if (excused !== null) {
    console.log(`  [SKIP] no native pack stands at ${builtNativePackDir()} and ${excused.because}: the row reads built files, so this host proves nothing here`)
    finish()
  }
  check('a native pack stands in this checkout', false, `${builtNativePackDir()} holds no readable manifest`, `build it: ${NATIVE_BUILD_COMMAND}`)
  finish()
}
const metadata = cargo === null ? null : runInNativeWorkspace('cargo', ['metadata', '--locked', '--no-deps', '--format-version', '1', '--manifest-path', NATIVE_WORKSPACE_MANIFEST], { capture: true })
const targetDirectory = metadata !== null && metadata.status === 0 ? (JSON.parse(metadata.stdout) as { target_directory: string }).target_directory : ''
for (const entry of manifest.files) {
  const found = machinePathsIn(readFileSync(join(builtNativePackDir(), entry.file)), [ROOT, targetDirectory])
  if (process.platform === 'win32') {
    console.log(`  [SKIP] ${entry.file} holds ${found.length} string(s) that name a folder of this machine: on Windows the transcriber's C and C++ take no prefix map yet, so the count is stated and not held`)
    continue
  }
  check(`${entry.file} holds no string that names the workspace, cargo's target folder, a build script's folder or a crate's source under an absolute root`, found.length === 0, `${found.length} string(s), the first: ${found.slice(0, 3).join(' | ')}`, MAP_FIX)
}

finish()
