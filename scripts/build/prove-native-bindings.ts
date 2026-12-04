#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { builtNativeManifest, builtNativePackDir } from '../lib/nativePackFixture.ts'
import {
  isNativeSystem,
  missingNativeDeclarations,
  NATIVE_BINDINGS_COMMAND,
  NATIVE_BINDINGS_FILE,
  NATIVE_BINDINGS_SYSTEM,
  NATIVE_EXPORTS_FILE,
  NATIVE_PACK_BINDINGS,
  NATIVE_PACK_EXPORTS,
  NATIVE_SYSTEMS,
  nativeDeclarations,
  type NativeExportNames,
} from '../vendor/nativeBindings.ts'
import { nativeToolVersion } from '../vendor/nativeCargo.ts'
import { NATIVE_EXPORTS } from '../../src/platform/native/exports.ts'
import { NATIVE_BUILD_COMMAND, NATIVE_PACKS, NATIVE_WORKSPACE_PATH, nativeSourceTreeDigest } from '../../src/platform/native/pack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 700)}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
function finish(): never {
  console.log(failures === 0 ? '\nprove-native-bindings: green' : `\nprove-native-bindings: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

console.log('§1 every name an operating system builds has a declaration')
const committed = readFileSync(join(ROOT, NATIVE_BINDINGS_FILE), 'utf8')
const declared = new Map([...nativeDeclarations(committed)].map(([namespace, items]) => [namespace, new Set(items.flatMap(item => /^export function (\w+)\(/.exec(item)?.[1] ?? []))]))
for (const system of NATIVE_SYSTEMS) {
  const undeclared = NATIVE_PACKS.flatMap(pack => NATIVE_EXPORTS[system][pack].filter(name => !declared.get(pack)?.has(name)).map(name => `${pack}.${name}`))
  check(`${NATIVE_BINDINGS_FILE} declares every ${system} name of ${NATIVE_EXPORTS_FILE}`, undeclared.length === 0, undeclared.join(', '), `on macOS, ${NATIVE_BINDINGS_COMMAND}; on ${system}, the same command writes that system's names`)
}

const manifest = builtNativeManifest()
if (manifest === null) {
  if (nativeToolVersion('cargo') === null) {
    console.log(`  [SKIP] no native pack stands at ${builtNativePackDir()} and this host has no cargo to build one: the generated files are compared with a build, so the rest proves nothing here`)
    finish()
  }
  check('a native pack stands in this checkout', false, `${builtNativePackDir()} holds no readable manifest`, `build it: ${NATIVE_BUILD_COMMAND}`)
  finish()
}

console.log('§2 the committed files are what this build generates')
const sources = nativeSourceTreeDigest(join(ROOT, NATIVE_WORKSPACE_PATH))
check('the pack is built from the sources in the tree', manifest.sourceTreeDigest === sources, `the pack names ${manifest.sourceTreeDigest.slice(0, 12)}…, the sources are ${sources.slice(0, 12)}…`, `rebuild it: ${NATIVE_BUILD_COMMAND}`)
const exportsPath = join(builtNativePackDir(), NATIVE_PACK_EXPORTS)
const bindingsPath = join(builtNativePackDir(), NATIVE_PACK_BINDINGS)
check('the pack carries its generated bindings', existsSync(exportsPath) && existsSync(bindingsPath), `${NATIVE_PACK_EXPORTS} or ${NATIVE_PACK_BINDINGS} is absent from ${builtNativePackDir()}`, `rebuild it: ${NATIVE_BUILD_COMMAND}`)
if (!existsSync(exportsPath) || !existsSync(bindingsPath)) finish()
const built = JSON.parse(readFileSync(exportsPath, 'utf8')) as { system: string; exports: Partial<NativeExportNames> }
const system = built.system
check(`the pack's names are for a system ${NATIVE_EXPORTS_FILE} holds`, isNativeSystem(system), `it names ${system}`, 'NATIVE_SYSTEMS in scripts/vendor/nativeBindings.ts')
if (!isNativeSystem(system)) finish()
for (const pack of NATIVE_PACKS) {
  const names = built.exports[pack]
  if (names === undefined) {
    console.log(`  [SKIP] ${pack} is not built here, so its ${system} names are not compared`)
    continue
  }
  const held: readonly string[] = NATIVE_EXPORTS[system][pack]
  const added = names.filter(name => !held.includes(name))
  const gone = held.filter(name => !names.includes(name))
  check(`${NATIVE_EXPORTS_FILE} holds the ${system} names this build exports from ${pack}`, added.length === 0 && gone.length === 0, `built and not held: ${added.join(', ') || 'none'} · held and not built: ${gone.join(', ') || 'none'}`, NATIVE_BINDINGS_COMMAND)
}
const generated = readFileSync(bindingsPath, 'utf8')
const whole = system === NATIVE_BINDINGS_SYSTEM && NATIVE_PACKS.every(pack => built.exports[pack] !== undefined)
if (whole) {
  check(`${NATIVE_BINDINGS_FILE} is this build's declarations, byte for byte`, generated === committed, `the two differ; the first declarations this build has and the file lacks: ${missingNativeDeclarations(generated, committed).slice(0, 6).join(' · ') || 'none (the file holds more)'}`, NATIVE_BINDINGS_COMMAND)
} else {
  const missing = missingNativeDeclarations(generated, committed)
  check(
    `${NATIVE_BINDINGS_FILE} holds every declaration this ${system} build generates`,
    missing.length === 0,
    missing.slice(0, 8).join(' · '),
    `${NATIVE_BINDINGS_FILE} is written from a ${NATIVE_BINDINGS_SYSTEM} build: run ${NATIVE_BINDINGS_COMMAND} there. An export only ${system} builds is not in that file, and needs its declarations merged in scripts/vendor/nativeBindings.ts`,
  )
}

finish()
