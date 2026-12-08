import assert from 'node:assert/strict'
import { parse } from 'yaml'
import { nativeExportsEverywhere } from '../../src/platform/native/loader.ts'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { bundledVendorPacks, checkBundledVendorPacks, vendorPackTreeDigest } from '../release/payloadContract.mjs'
import { RELEASE_TARGETS, buildPlatformOf } from '../../src/platform/update-channel/releaseTarget.ts'
import { nativeCargoTriple, nativePlatform } from '../../src/platform/native/pack.ts'

const root = resolve(import.meta.dir, '../..')
const scratch = mkdtempSync(join(tmpdir(), 'whisper-archives-'))
const digest = (bytes: string): string => createHash('sha256').update(bytes).digest('hex')
const VERSION = '0.0.0-fixture'
const write = (file: string, bytes: string): void => { mkdirSync(resolve(file, '..'), { recursive: true }); writeFileSync(file, bytes) }
try {
  for (const target of RELEASE_TARGETS) {
    const payload = join(scratch, target)
    mkdirSync(payload)
    write(join(payload, 'manifest.json'), JSON.stringify({ version: VERSION, degraded: [], onDeviceTranscriber: { vendored: false } }))
    for (const pack of bundledVendorPacks(target)) {
      for (const file of pack.files) write(join(payload, pack.dir, file), 'fixture')
      write(join(payload, pack.dir, '.vendor-manifest.json'), JSON.stringify({ platform: pack.platform, version: pack.version, binary: pack.binary, binarySha256: digest('fixture'), ...(pack.record ?? {}), ...(pack.tree === true ? vendorPackTreeDigest(join(payload, pack.dir)) : {}) }))
    }
    assert.equal(checkBundledVendorPacks(payload, target).ok, false, `${target}: an archive without Whisper must fail`)
    const ship = buildPlatformOf(target)
    const platform = nativePlatform(ship.platform, ship.arch)
    const path = `vendor/native/${platform}`
    const file = `mercury_native_whisper.${platform}.node`
    const addon = join(payload, path, file)
    const whisper = { version: '0.1.0', engine: { name: 'whisper.cpp', version: '1.8.3' } }
    const record = { name: 'mercury-native', stamp: VERSION, platform, files: [{ file, sha256: digest('fixture'), packs: ['whisper'] }], packs: { whisper }, crates: [{ name: 'mercury_whisper', version: '0.1.0', license: 'Mercury' }, { name: 'whisper-rs', version: '0.16.0', license: 'Unlicense' }] }
    write(addon, 'fixture')
    write(join(payload, path, '.vendor-manifest.json'), JSON.stringify(record))
    write(join(payload, path, 'NOTICES.json'), JSON.stringify(record))
    write(join(payload, path, 'licenses/whisper.cpp-1.8.3/LICENSE'), 'fixture licence')
    write(join(payload, path, 'licenses/whisper-rs-0.16.0.txt'), 'fixture licence')
    write(join(payload, 'manifest.json'), JSON.stringify({ version: VERSION, degraded: [], onDeviceTranscriber: { vendored: true, path, platform, version: whisper.version, engine: whisper.engine, addon: file, addonSha256: digest('fixture') } }))
    assert.equal(checkBundledVendorPacks(payload, target).ok, true, JSON.stringify(checkBundledVendorPacks(payload, target)))
    write(addon, 'corrupt')
    assert.equal(checkBundledVendorPacks(payload, target).ok, false, `${target}: changed addon bytes fail`)
    write(addon, 'fixture')
    rmSync(join(payload, path, 'licenses/whisper.cpp-1.8.3/LICENSE'))
    assert.equal(checkBundledVendorPacks(payload, target).ok, false, `${target}: missing engine licence fails`)
    const plan = spawnSync(process.execPath, [join(root, 'scripts/vendor/build-native.ts'), '--pack', 'whisper', '--plan', '--verbose', '--target', target], { cwd: root, env: process.env, encoding: 'utf8' })
    assert.equal(plan.status, 0, plan.stderr)
    const decision = JSON.parse(plan.stdout)
    assert.equal(decision.platform, platform)
    assert.equal(decision.triple, nativeCargoTriple(platform))
    assert.ok(decision.cargoArgs?.includes('--locked'), 'pack builds hold the bindgen lockfile')
    assert.ok(decision.cargoArgs?.includes('-vv'), 'the bench can retain full build-script output')
    assert.equal(decision.env.GGML_NATIVE, 'OFF')
    assert.equal(decision.env.GGML_OPENMP, 'OFF')
    if (target === 'windows-arm64') {
      assert.equal(decision.env.CMAKE_GENERATOR, 'Ninja')
      assert.equal(decision.env.CMAKE_C_COMPILER, 'clang-cl')
      assert.equal(decision.env.CMAKE_CXX_COMPILER, 'clang-cl')
      assert.equal(decision.env.CMAKE_CXX_COMPILER_TARGET, 'aarch64-pc-windows-msvc')
      assert.ok(String(decision.env.CXXFLAGS ?? '').split(/\s+/).includes('/EHsc'), 'clang-cl compiles whisper.cpp with exceptions on (/EHsc): gguf.cpp uses try')
      assert.equal(decision.env.WHISPER_DONT_GENERATE_BINDINGS, undefined, 'the bundled bindings were generated on Linux and their struct layouts fail on Windows: bindgen runs when libclang is present')
    }
    if (target === 'windows-x64') {
      for (const name of ['CMAKE_C_FLAGS_RELEASE', 'CMAKE_CXX_FLAGS_RELEASE']) {
        const flags = String(decision.env[name] ?? '').split(/\s+/)
        assert.ok(['/MD', '/O2', '/Ob2', '/DNDEBUG'].every(flag => flags.includes(flag)), `${name} holds CMake's Release flags (/MD /O2 /Ob2 /DNDEBUG): under the Visual Studio generator the cmake crate sets it to cc's flags at opt-level 0 unless the plan hands it one, and whisper.cpp compiles unoptimized — toolchainEnv in scripts/vendor/nativeCargo.ts; got ${decision.env[name] ?? 'unset'}`)
      }
    }
    console.log(`${target}: absent, present, corrupt, missing licence and toolchain decision verified`)
  }
  const builtManifest = JSON.parse(readFileSync(join(root, 'dist/manifest.json'), 'utf8'))
  if ((builtManifest.degraded as string[] | undefined)?.includes('on-device-transcriber')) {
    console.log(`  [SKIP] this build carries no on-device transcriber pack (dist/manifest.json degraded: on-device-transcriber) — the built-payload row reads a build made with the pack; the release workflow builds it`)
  } else {
    const built = checkBundledVendorPacks(join(root, 'dist'), builtManifest.target.release)
    assert.equal(built.ok, true, JSON.stringify(built.findings))
    console.log(`${builtManifest.target.release}: the real built payload carries its verified Whisper pack`)
  }
  const workflow = readFileSync(join(root, '.github/workflows/private-release.yml'), 'utf8')
  const step = workflow.split('- name: Build the on-device transcriber pack')[1]?.split('- name:')[0] ?? ''
  assert.ok(step.includes('build-native.ts --pack whisper --check --target'), '.github/workflows/private-release.yml on-device transcriber step must run build-native.ts --pack whisper --check --target')
  assert.ok(!step.includes('continue-on-error'), '.github/workflows/private-release.yml on-device transcriber step must not set continue-on-error')
  assert.match(workflow, /LLVM toolchain for the on-device transcriber/)
  assert.match(workflow, /windows-11-arm/)
  assert.doesNotMatch(readFileSync(join(root, 'scripts/release/package.mjs'), 'utf8'), /new Set\(\[[^\]]*'on-device-transcriber'/)
  const probeText = readFileSync(join(root, '.github/workflows/whisper-pack-probe.yml'), 'utf8')
  const probe = parse(probeText)
  const release = parse(workflow)
  assert.deepEqual(Object.keys(probe.on), ['workflow_dispatch'])
  assert.ok(probe.jobs.probe.strategy.matrix.include.includes("[inputs.target || 'windows-arm64']"), '.github/workflows/whisper-pack-probe.yml matrix include must default to windows-arm64')
  assert.deepEqual([...probe.on.workflow_dispatch.inputs.target.options].sort(), [...RELEASE_TARGETS].sort())
  assert.equal(probe.on.workflow_dispatch.inputs.target.default, 'windows-arm64')
  assert.deepEqual(probe.permissions, { contents: 'read' })
  assert.deepEqual(Object.keys(probe.jobs), ['probe'])
  const job = probe.jobs.probe
  assert.equal(job.if, undefined, 'the bench is dispatch-only like private-release.yml; a repository-name guard would name an unpublished repository in tracked text')
  const rows = JSON.parse(/fromJSON\('([\s\S]+)'\)/.exec(job.strategy.matrix.include)?.[1] ?? 'null')
  assert.deepEqual(Object.keys(rows).sort(), [...RELEASE_TARGETS].sort())
  for (const target of RELEASE_TARGETS) {
    const row = rows[target][0]
    const releaseRow = release.jobs.package.strategy.matrix.include.find((r: { target: string }) => r.target === target)
    assert.deepEqual(row, releaseRow, `${target}: probe uses the release runner and toolchain target`)
  }
  const stepNamed = (steps: Array<{ name?: string }>, name: string): any => steps.find(s => s.name === name)
  for (const name of ['Rust toolchain (pinned stable)', 'cmake for the on-device transcriber pack', 'LLVM toolchain for the on-device transcriber (Windows ARM64)']) {
    assert.deepEqual(stepNamed(job.steps, name), stepNamed(release.jobs.package.steps, name), name)
  }
  const buildStep = stepNamed(job.steps, 'Build the on-device transcriber pack')
  assert.equal(buildStep['continue-on-error'], undefined)
  assert.match(buildStep.run, /build-native\.ts --pack whisper --target.*--force --verbose/)
  assert.match(buildStep.run, /build-native\.ts --pack whisper --check --target/)
  const loadStep = stepNamed(job.steps, 'Load the pack with host and vendored Node')
  assert.equal(loadStep['continue-on-error'], undefined)
  for (const name of nativeExportsEverywhere('whisper')) assert.ok(loadStep.run.includes(`'${name}'`), `load checks ${name}`)
  assert.match(loadStep.run, /assert\.equal\(manifest\.platform,.*process\.platform/)
  assert.match(loadStep.run, /vendor\/node\/extracted/)
  const upload = job.steps.find((s: { uses?: string }) => s.uses?.startsWith('actions/upload-artifact@'))
  assert.equal(upload.if, 'always()')
  assert.equal(upload.with['include-hidden-files'], true)
  assert.match(upload.with.path, /bindings\.rs/)
  assert.match(upload.with.path, /whisper-probe/)
  console.log('prove-whisper-archives: green — every release target requires a verified Whisper pack; isolated bench builds and loads it')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
