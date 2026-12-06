#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtNativeManifest, builtNativePackDir, nativePackNotExpected, removeOrKeepScratch } from '../lib/nativePackFixture.ts'
import { nativeToolVersion } from '../vendor/nativeCargo.ts'
import { NATIVE_BUILD_COMMAND } from '../../src/platform/native/pack.ts'

const ROOM_FIX = `the macOS link arguments in native/crates/napi/build.rs (-headerpad_max_install_names); then ${NATIVE_BUILD_COMMAND} --force`
const LONG_NAME_CHARS = 1000

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 700)}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
function finish(): never {
  console.log(failures === 0 ? '\nprove-native-header-room: green' : `\nprove-native-header-room: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
const lastLine = (text: string): string => text.trim().split('\n').slice(-1)[0] ?? ''

console.log('§1 a packager can give each built file a longer install name')
if (process.platform !== 'darwin') {
  console.log('  [SKIP] an install name is rewritten on macOS only, where Homebrew gives each library the path it is poured to: this host builds no file that carries one')
  finish()
}
const manifest = builtNativeManifest()
if (manifest === null) {
  const excused = nativePackNotExpected(nativeToolVersion('cargo') !== null)
  if (excused !== null) {
    console.log(`  [SKIP] no native pack stands at ${builtNativePackDir()} and ${excused.because}: the row reads built files, so this host proves nothing here`)
    finish()
  }
  check('a native pack stands in this checkout', false, `${builtNativePackDir()} holds no readable manifest`, `build it: ${NATIVE_BUILD_COMMAND}`)
  finish()
}
const scratch = mkdtempSync(join(tmpdir(), 'native-header-room-'))
for (const entry of manifest.files) {
  const copy = join(scratch, entry.file)
  copyFileSync(join(builtNativePackDir(), entry.file), copy)
  const longName = `/${'a'.repeat(LONG_NAME_CHARS - entry.file.length - 2)}/${entry.file}`
  const renamed = spawnSync('install_name_tool', ['-id', longName, copy], { encoding: 'utf8', timeout: 60_000 })
  if (renamed.error !== undefined || /xcode-select|xcrun: error/.test(renamed.stderr ?? '')) {
    console.log(`  [SKIP] ${entry.file}: install_name_tool does not run on this host (${renamed.error?.message ?? lastLine(renamed.stderr ?? '')}), so its header was not read; the Xcode command line tools carry it (xcode-select --install)`)
    continue
  }
  const named = spawnSync('otool', ['-D', copy], { encoding: 'utf8', timeout: 60_000 })
  check(
    `${entry.file} takes an install name of ${LONG_NAME_CHARS} characters`,
    renamed.status === 0 && lastLine(named.stdout ?? '') === longName,
    renamed.status === 0 ? `it still reads ${lastLine(named.stdout ?? '')}` : lastLine(renamed.stderr ?? ''),
    ROOM_FIX,
  )
}
removeOrKeepScratch(scratch)

finish()
