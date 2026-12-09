import nodeLock from '../../vendor/node.lock.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { prewarmInstalledBundle } from '../../src/platform/update-channel/installedCompileCache.ts'
import { pruneSupersededVersions, uninstallLayout, type LayoutRoots } from '../../src/platform/update-channel/installLayout.ts'
import { copyDistCli } from '../lib/copyDistChunks.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { COMPILE_CACHE_MAX_BYTES, COMPILE_CACHE_MAX_FILES, COMPILE_CACHE_PRUNE_INTERVAL_MS, pruneCompileCache } from '../../src/platform/node-runtime/compileCachePrune.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
assert.ok(process.env.MERCURY_CONFIG_DIR, 'the proof needs a scratch config home')
const scratch = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR, 'compile-bound-'))
process.env.MERCURY_CONFIG_DIR = scratch
const bucketName = `v${nodeLock.version}-arm64-1234abcd-501`
const makeHome = (name: string): string => { const home = join(scratch, name); mkdirSync(join(home, 'compile-cache'), { recursive: true }); return home }
const bucketOf = (home: string, name = bucketName): string => { const path = join(home, 'compile-cache', name); mkdirSync(path, { recursive: true }); return path }
const sparse = (path: string, bytes: number): void => { writeFileSync(path, ''); truncateSync(path, bytes) }
try {
  const huge = makeHome('huge')
  const hugeBucket = bucketOf(huge)
  sparse(join(hugeBucket, '00000001'), COMPILE_CACHE_MAX_BYTES + 1)
  assert.equal((await pruneCompileCache(huge, { NODE_COMPILE_CACHE: join(huge, 'compile-cache') })).state, 'complete')
  assert.deepEqual(readdirSync(hugeBucket), [])
  writeFileSync(join(hugeBucket, 'new-cache'), 'kept')
  assert.equal((await pruneCompileCache(huge, {})).state, 'fresh')
  assert.equal(readFileSync(join(hugeBucket, 'new-cache'), 'utf8'), 'kept')
  console.log('PASS oversized cache evicted, its writable directory restored, hourly repeat skipped')

  const many = makeHome('many')
  const manyBucket = bucketOf(many)
  for (let i = 0; i <= COMPILE_CACHE_MAX_FILES; i++) writeFileSync(join(manyBucket, i.toString(16).padStart(8, '0')), '')
  assert.equal((await pruneCompileCache(many, {})).state, 'complete')
  assert.deepEqual(readdirSync(manyBucket), [])
  console.log('PASS file-count cap bounds tiny-file growth too')

  const combined = makeHome('combined')
  const older = bucketOf(combined)
  const newer = bucketOf(combined, 'v24.22.2-x64-abcdef12')
  sparse(join(older, '00000001'), COMPILE_CACHE_MAX_BYTES / 2 + 1)
  sparse(join(newer, '00000001'), COMPILE_CACHE_MAX_BYTES / 2 + 1)
  utimesSync(join(older, '00000001'), 1, 1)
  assert.deepEqual((await pruneCompileCache(combined, {})).removed, [bucketName])
  assert.deepEqual(readdirSync(older), [])
  assert.deepEqual(readdirSync(newer), ['00000001'])
  console.log('PASS aggregate byte cap keeps the newer bucket')

  const preserved = makeHome('preserved')
  const own = bucketOf(preserved)
  sparse(join(own, '00000001'), COMPILE_CACHE_MAX_BYTES + 1)
  assert.equal((await pruneCompileCache(preserved, { NODE_COMPILE_CACHE: join(scratch, 'operator-cache') })).state, 'skipped')
  assert.equal((await pruneCompileCache(preserved, { NODE_DISABLE_COMPILE_CACHE: '1' })).state, 'skipped')
  assert.deepEqual(readdirSync(own), ['00000001'])
  const foreign = bucketOf(preserved, 'not-a-node-cache')
  writeFileSync(join(foreign, 'keep'), 'untouched')
  if (process.platform !== 'win32') {
    const linked = makeHome('linked')
    rmSync(join(linked, 'compile-cache'), { recursive: true })
    symlinkSync(join(preserved, 'compile-cache'), join(linked, 'compile-cache'))
    assert.equal((await pruneCompileCache(linked, {})).state, 'skipped')
    symlinkSync(foreign, join(preserved, 'compile-cache', 'v24.23.0-x64-1234abcd'))
  }
  const results = await Promise.all([pruneCompileCache(preserved, {}), pruneCompileCache(preserved, {})])
  assert.equal(results.filter(result => result.state === 'complete').length, 1)
  assert.ok(results.every(result => ['complete', 'busy', 'fresh'].includes(result.state)), `concurrent pruneCompileCache returned unexpected states=${results.map(r => r.state).join(',')}; check compileCachePrune.ts`)
  assert.equal(readFileSync(join(foreign, 'keep'), 'utf8'), 'untouched')
  console.log('PASS opt-out, external pin, foreign folders, symlinks and concurrent boots are respected')

  const tomb = join(huge, 'compile-cache', `.prune-${bucketName}-00000000-0000-4000-8000-000000000000`)
  mkdirSync(tomb)
  writeFileSync(join(tomb, 'left-on-exit'), 'cache')
  const old = new Date(Date.now() - COMPILE_CACHE_PRUNE_INTERVAL_MS - 1000)
  utimesSync(join(huge, 'compile-cache', '.last-prune'), old, old)
  assert.equal((await pruneCompileCache(huge, {})).state, 'complete')
  const remainingAfterTomb = readdirSync(join(huge, 'compile-cache'))
  assert.ok(!remainingAfterTomb.includes(tomb.split(/[\\/]/).pop()!), `pruneCompileCache left interrupted retired dir behind (entries=${remainingAfterTomb.join(',')}); check compileCachePrune.ts`)
  console.log('PASS the next pass finishes an interrupted retired-directory removal')

  const legacy = makeHome('activation')
  const dist = join(import.meta.dir, '../../dist')
  const built = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8')) as { version: string }
  const installs = join(legacy, 'versions')
  const installed = join(installs, built.version)
  const lock = join(installs, '.update.lock')
  mkdirSync(installed, { recursive: true })
  mkdirSync(lock)
  copyDistCli(dist, installed)
  const activationCache = join(legacy, 'compile-cache')
  const query = (preload?: string): string => {
    const vars: NodeJS.ProcessEnv = { ...process.env, MERCURY_CONFIG_DIR: legacy, MERCURY_VERSIONS_DIR: installs, NODE_COMPILE_CACHE: activationCache }
    delete vars.NODE_DISABLE_COMPILE_CACHE
    if (preload) vars.NODE_OPTIONS = `--require ${JSON.stringify(preload)}`
    const r = spawnSync(nodeBinPath(), [join(installed, 'mercury.mjs'), '--version'], { env: vars, encoding: 'utf8', timeout: 25_000 })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), `Mercury ${built.version}`)
    return readdirSync(activationCache).filter(b => b.startsWith('v')).flatMap(b => readdirSync(join(activationCache, b))).filter(f => f.startsWith('.mercury-')).join(' ')
  }
  writeFileSync(join(lock, 'pid'), String(process.pid))
  assert.equal(query(), '', 'a pre-switch smoke warmed a noncurrent payload')
  writeFileSync(join(installs, 'current.txt'), built.version)
  writeFileSync(join(lock, 'pid'), String(process.ppid))
  assert.equal(query(), '', 'a version query outside the installing parent started a warm')
  writeFileSync(join(lock, 'pid'), String(process.pid))
  const broken = join(legacy, 'warm-fails.cjs')
  const attempted = join(legacy, 'warm-attempted')
  writeFileSync(broken, `if (process.argv[2] === '--prewarm-install-cache') { require('node:fs').writeFileSync(${JSON.stringify(attempted)}, 'yes'); throw new Error('fixture: warm failed') }`)
  assert.equal(query(broken), '', 'a failed warm must leave the activation smoke successful without a receipt')
  assert.ok(existsSync(attempted), 'the failed-warm fixture never reached the helper')
  assert.match(query(), /^\.mercury-[0-9a-f]{64}\.json$/, 'the final version smoke from the installing parent did not leave one receipt')
  console.log('PASS only the final version smoke from the installing parent warms an unprepared install')

  const live = makeHome('node')
  const cache = join(live, 'compile-cache')
  const entry = join(live, 'fixture.mjs')
  writeFileSync(entry, 'export const answer = 42; console.log(answer)\n')
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_COMPILE_CACHE: cache }
  delete env.NODE_DISABLE_COMPILE_CACHE
  const node = nodeBinPath()
  const run = () => { const result = spawnSync(node, [entry], { env, encoding: 'utf8', timeout: 30_000 }); assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.trim(), '42') }
  run()
  const nodeBucket = readdirSync(cache).find(name => name.startsWith('v'))!
  assert.ok(nodeBucket, `Node compile cache created no v* bucket dir (entries=${readdirSync(cache).join(',')}); check compileCachePrune.ts`)
  sparse(join(cache, nodeBucket, 'oversized'), COMPILE_CACHE_MAX_BYTES + 1)
  assert.deepEqual((await pruneCompileCache(live, env)).removed, [nodeBucket])
  run()
  const repopulated = readdirSync(join(cache, nodeBucket))
  assert.ok(repopulated.length > 0, `Node did not repopulate evicted compile-cache bucket ${nodeBucket} (entries=0); check compileCachePrune.ts`)
  console.log('PASS Node runs and repopulates after eviction; boot schedules the pruner without awaiting it')
  const versionsDir = join(scratch, 'versions')
  const version = '1.2.3'
  const payload = join(versionsDir, version)
  mkdirSync(payload, { recursive: true })
  const primary = join(payload, 'mercury.mjs')
  const chunk = join(payload, 'chunk-0123456789abcdef.mjs')
  const sideEffect = join(scratch, 'evaluated')
  writeFileSync(primary, "import './chunk-0123456789abcdef.mjs'\n")
  writeFileSync(chunk, `import { writeFileSync } from 'node:fs'; await Promise.resolve(); writeFileSync(${JSON.stringify(sideEffect)}, 'yes')`)
  process.env.MERCURY_NODE = node
  delete process.env.NODE_DISABLE_COMPILE_CACHE
  process.env.NODE_COMPILE_CACHE = join(scratch, 'external')
  assert.equal((await prewarmInstalledBundle(payload, 'mercury.mjs')).state, 'skipped')
  delete process.env.NODE_COMPILE_CACHE
  process.env.NODE_DISABLE_COMPILE_CACHE = '1'
  assert.equal((await prewarmInstalledBundle(payload, 'mercury.mjs')).state, 'skipped')
  assert.ok(!existsSync(join(process.env.MERCURY_CONFIG_DIR!, 'compile-cache')), 'operator override or opt-out created the managed cache')
  delete process.env.NODE_DISABLE_COMPILE_CACHE
  const firstBootCache = join(process.env.MERCURY_CONFIG_DIR!, 'compile-cache')
  mkdirSync(firstBootCache, { recursive: true })
  const { acquirePidLock, releasePidLock } = await import('../../src/platform/substrate/pidLock.ts')
  const pruning = join(firstBootCache, '.prune.lock')
  assert.ok((await acquirePidLock(pruning, 'first-boot', { liveness: 'assume-alive' })).held, 'the proof takes the prune lock of a fresh compile-cache folder before the prewarm starts: acquirePidLock in src/platform/substrate/pidLock.ts')
  const publishing = prewarmInstalledBundle(payload, 'mercury.mjs')
  await releasePidLock(pruning, 'first-boot')
  const result = await publishing
  assert.deepEqual(result, { state: 'warmed', modules: 2 })
  assert.ok(!existsSync(sideEffect), 'the installer evaluated a bundle body')
  const compiled = join(process.env.MERCURY_CONFIG_DIR!, 'compile-cache')
  const ordinary = spawnSync(node, [primary], { env: { ...process.env, NODE_COMPILE_CACHE: compiled, NODE_DEBUG_NATIVE: 'COMPILE_CACHE' }, encoding: 'utf8' })
  assert.equal(ordinary.status, 0, ordinary.stderr)
  assert.ok(existsSync(sideEffect), 'ordinary invocation did not evaluate the module')
  for (const name of ['mercury.mjs', 'chunk-0123456789abcdef.mjs']) {
    assert.ok(ordinary.stderr.split('\n').some(line => line.includes(name) && line.includes('was accepted')), `V8 did not accept prewarmed ${name}: ${ordinary.stderr}`)
  }
  const binDir = join(scratch, 'bin')
  const boundBucket = join(compiled, readdirSync(compiled).find(name => name.startsWith('v'))!)
  const receipt = readdirSync(boundBucket).find(name => name.startsWith('.mercury-'))!
  const ownedKeys = JSON.parse(readFileSync(join(boundBucket, receipt), 'utf8')) as string[]
  writeFileSync(join(boundBucket, 'foreign-file'), 'keep')
  const roots: LayoutRoots = { versionsDir, binDir, shimPath: join(binDir, 'mercury'), isWindows: false }
  writeFileSync(join(versionsDir, 'current.txt'), '1.2.4')
  writeFileSync(join(payload, 'manifest.json'), '{}')
  assert.deepEqual(pruneSupersededVersions(roots, []).removed, [version])
  assert.ok(ownedKeys.length >= 2 && !ownedKeys.some(key => existsSync(join(boundBucket, key))), 'version prune retained its Node cache keys')
  assert.equal(readFileSync(join(boundBucket, 'foreign-file'), 'utf8'), 'keep')
  const receiptNames = readdirSync(compiled).filter(name => name.startsWith('v')).flatMap(name => readdirSync(join(compiled, name)))
  assert.ok(!receiptNames.some(name => name.startsWith('.mercury-')), 'pruning the payload left a compile-cache receipt')
  uninstallLayout(roots)
  assert.ok(!existsSync(versionsDir), 'uninstall left an owned cache namespace')
  mkdirSync(join(versionsDir, '.compile-cache'), { recursive: true })
  writeFileSync(join(versionsDir, '.compile-cache', 'foreign'), 'keep')
  writeFileSync(join(versionsDir, 'current.txt'), version)
  uninstallLayout(roots)
  assert.equal(readFileSync(join(versionsDir, '.compile-cache', 'foreign'), 'utf8'), 'keep')
  console.log('PASS install links without evaluation, both V8 records hit on first use, and prune/uninstall preserve foreign data')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
