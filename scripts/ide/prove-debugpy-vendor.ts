#!/usr/bin/env bun

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { debugpyBinaryPlatform, debugpyDebugSymbols, debugpyShips } from '../vendor/debugpyPack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const LOCK = join(ROOT, 'vendor', 'debugpy.lock.json')
const EXTRACT = join(ROOT, 'vendor', 'debugpy', 'extracted')
const DIST_MANIFEST = join(ROOT, 'dist', 'manifest.json')
const DIST_VENDOR = join(ROOT, 'dist', 'vendor', 'debugpy')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')

function walkFiles(dir: string, base = dir): Array<{ rel: string; sha256: string }> {
  const out: Array<{ rel: string; sha256: string }> = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(p, base))
    else if (entry.isFile()) {
      const rel = relative(base, p)
      if (rel === '.vendor-manifest.json') continue
      out.push({ rel, sha256: sha256(readFileSync(p)) })
    }
  }
  return out
}

console.log('============================================================')
console.log(' debugpy vendor contract — lock · fetch --check · manifest')
console.log('============================================================')

const lock = JSON.parse(readFileSync(LOCK, 'utf8')) as {
  name: string
  version: string
  wheel: string
  url: string
  sha256: string
  sizeBytes: number
  license: string
  licenseFiles: string[]
  adapterEntry: string
}

section('(2) fetch --check honesty (no network)')
{
  const bun = process.env.BUN ?? join(process.env.HOME ?? '', '.bun', 'bin', 'bun')
  const r = spawnSync(bun, ['run', join(ROOT, 'scripts', 'vendor', 'fetch-debugpy.ts'), '--check'], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env },
  })
  const cacheValidOnDisk = existsSync(join(EXTRACT, '.vendor-manifest.json'))
  if (cacheValidOnDisk) {
    check('--check exits 0 for a present cache', r.status === 0, `exit ${r.status}: ${(r.stderr || r.stdout).slice(0, 200)}; the --check branch of scripts/vendor/fetch-debugpy.ts must exit 0 when the extracted cache and its .vendor-manifest.json are valid`)
  } else {
    check('--check exits 2 for an absent cache', r.status === 2, `exit ${r.status}; the --check branch of scripts/vendor/fetch-debugpy.ts must exit 2 when vendor/debugpy/extracted is absent`)
    check('--check names the remedy', (r.stderr ?? '').includes('fetch-debugpy.ts'), `${r.stderr.slice(0, 200)}; the absent-cache message in scripts/vendor/fetch-debugpy.ts must name fetch-debugpy.ts`)
  }
}

section('(3) extraction determinism (cache present only)')
if (existsSync(join(EXTRACT, '.vendor-manifest.json'))) {
  const vman = JSON.parse(readFileSync(join(EXTRACT, '.vendor-manifest.json'), 'utf8')) as {
    version: string
    wheelSha256: string
    fileCount: number
    treeDigest: string
    leftOut?: { debugSymbols: { files: number; bytes: number } }
  }
  check('vendor manifest matches the lock', vman.version === lock.version && vman.wheelSha256 === lock.sha256, 'the extracted cache is stale against vendor/debugpy.lock.json: rerun bun run scripts/vendor/fetch-debugpy.ts')
  const files = walkFiles(EXTRACT)
  check(`file count matches (${vman.fileCount})`, files.length === vman.fileCount, `${files.length} on disk`)
  const digest = sha256(files.map(f => `${f.rel} ${f.sha256}`).sort().join('\n'))
  check('treeDigest recomputes identically from the bytes', digest === vman.treeDigest, digest.slice(0, 16))
  check('adapter entry present', existsSync(join(EXTRACT, lock.adapterEntry, '__main__.py')), 'the extracted cache lacks the adapter: rerun bun run scripts/vendor/fetch-debugpy.ts')
  const symbols = vman.leftOut?.debugSymbols
  check(
    `the cache carries none of the wheel's .pdb debug symbols, which no line of debugpy opens (${symbols?.files ?? 0} files, ${symbols?.bytes ?? 0} bytes left out)`,
    symbols !== undefined && symbols.files > 0 && symbols.bytes > 0 && !files.some(f => debugpyDebugSymbols(f.rel)) && !files.some(f => f.rel.endsWith('.py') && readFileSync(join(EXTRACT, f.rel), 'utf8').includes('.pdb')),
    'the extraction in scripts/vendor/fetch-debugpy.ts must leave out every file debugpyDebugSymbols names and record the count in the manifest: rerun bun run scripts/vendor/fetch-debugpy.ts',
  )
  const binaries = files.filter(f => /\.(dll|exe|pyd|dylib|so)$/.test(f.rel))
  const targets = ['darwin', 'linux', 'win32'] as const
  const shipped = Object.fromEntries(targets.map(target => [target, binaries.filter(f => debugpyShips(target)(join(EXTRACT, f.rel)))])) as Record<(typeof targets)[number], typeof binaries>
  check(
    `each native binary of the wheel names one operating system and ships to that target alone (${targets.map(target => `${shipped[target].length} ${target}`).join(', ')}); every other file ships to all three`,
    binaries.length > 0 &&
      binaries.every(f => debugpyBinaryPlatform(f.rel) !== undefined && targets.filter(target => shipped[target].includes(f)).join() === debugpyBinaryPlatform(f.rel)) &&
      targets.every(target => shipped[target].length > 0 && files.filter(f => !binaries.includes(f)).every(f => debugpyShips(target)(join(EXTRACT, f.rel)))),
    `${binaries.filter(f => debugpyBinaryPlatform(f.rel) === undefined).map(f => f.rel).join(', ')}; debugpyBinaryPlatform in scripts/vendor/debugpyPack.ts must name the operating system of every binary the pinned wheel carries`,
  )
  for (const lf of lock.licenseFiles) {
    check(`licence/notice preserved: ${lf}`, existsSync(join(EXTRACT, lf)), 'the extracted cache lacks this file: rerun bun run scripts/vendor/fetch-debugpy.ts or fix licenseFiles in vendor/debugpy.lock.json')
  }
} else {
  console.log('  [SKIP — LOUD] no local vendor cache; extraction-determinism legs need it.')
  console.log('  remedy: bun run scripts/vendor/fetch-debugpy.ts  (downloads the pinned wheel once)')
}

section('(4) built-manifest truth (dist/manifest.json vs the real tree)')
if (existsSync(DIST_MANIFEST)) {
  const m = JSON.parse(readFileSync(DIST_MANIFEST, 'utf8')) as {
    pythonDebugger?: { vendored: boolean; version?: string; sha256?: string; adapterEntry?: string; remedy?: string }
    target: { platform: NodeJS.Platform }
    degraded: string[]
  }
  check('manifest carries the pythonDebugger record', m.pythonDebugger !== undefined, 'build.ts must write pythonDebugger into dist/manifest.json; rebuild with bun run build.ts')
  if (m.pythonDebugger?.vendored) {
    check('vendored claim ⇒ the tree ships', existsSync(join(DIST_VENDOR, 'debugpy', 'adapter', '__main__.py')))
    check('vendored version matches the lock', m.pythonDebugger.version === lock.version)
    check('vendored sha256 matches the lock', m.pythonDebugger.sha256 === lock.sha256)
    check("degraded[] carries no 'python-debugger'", !m.degraded.includes('python-debugger'), 'build.ts lists python-debugger in degraded only when debugpy is not vendored')
    const shippedVman = join(DIST_VENDOR, '.vendor-manifest.json')
    check('the shipped tree carries its vendor manifest', existsSync(shippedVman))
    check('the shipped tree carries no .pdb debug symbols', !walkFiles(DIST_VENDOR).some(f => debugpyDebugSymbols(f.rel)), 'dist/vendor/debugpy was built from a cache extracted before the symbols were left out: rerun bun run scripts/vendor/fetch-debugpy.ts, then bun run build.ts')
    const shippedNative = walkFiles(DIST_VENDOR).filter(f => debugpyBinaryPlatform(f.rel) !== undefined)
    check(`the shipped tree carries the native binaries of its target ${m.target.platform} alone (${shippedNative.length} files)`, shippedNative.length > 0 && shippedNative.every(f => debugpyBinaryPlatform(f.rel) === m.target.platform), `${shippedNative.filter(f => debugpyBinaryPlatform(f.rel) !== m.target.platform).map(f => f.rel).join(', ')}; build.ts must copy the debugpy cache through debugpyShips(SHIP.platform) from scripts/vendor/debugpyPack.ts`)
  } else {
    check("not-vendored claim ⇒ degraded[] carries 'python-debugger'", m.degraded.includes('python-debugger') === true, 'build.ts must add python-debugger to degraded when debugpy is not vendored')
    check('not-vendored claim ⇒ no tree ships', !existsSync(DIST_VENDOR), 'dist/vendor/debugpy exists though the manifest says not vendored: rebuild dist with bun run build.ts')
    check('not-vendored claim carries the remedy', typeof m.pythonDebugger?.remedy === 'string' && m.pythonDebugger.remedy.includes('fetch-debugpy'), 'the pythonDebugger record built by build.ts must carry a remedy naming fetch-debugpy')
  }
} else {
  console.log('  [SKIP — LOUD] no dist/manifest.json; build first (the pooled gate prebuilds dist).')
  failures++
}

section('(5) degraded-build seam (MERCURY_BUILD_NO_VENDOR_DEBUGPY=1, scratch outdir)')
{
  const scratch = mkdtempSync(join(tmpdir(), 'debugpy-degraded-build-'))
  try {
    const bun = process.env.BUN ?? join(process.env.HOME ?? '', '.bun', 'bin', 'bun')
    const r = spawnSync(bun, ['run', join(ROOT, 'build.ts')], {
      encoding: 'utf8',
      timeout: 300_000,
      cwd: ROOT,
      env: {
        ...process.env,
        MERCURY_BUILD_OUTDIR: scratch,
        MERCURY_BUILD_NO_VENDOR_DEBUGPY: '1',
        MERCURY_BUILD_TIME: '2026-01-01T00:00:00.000Z',
      },
    })
    check('degraded build succeeds (debugpy is optional)', r.status === 0, (r.stderr || r.stdout).slice(-300))
    const m = JSON.parse(readFileSync(join(scratch, 'manifest.json'), 'utf8')) as {
      pythonDebugger?: { vendored: boolean; remedy?: string }
      degraded: string[]
    }
    check('scratch manifest: vendored=false', m.pythonDebugger?.vendored === false, 'build.ts must honour MERCURY_BUILD_NO_VENDOR_DEBUGPY=1 and write pythonDebugger.vendored false')
    check("scratch manifest: degraded includes 'python-debugger'", m.degraded.includes('python-debugger'), 'build.ts must add python-debugger to degraded under MERCURY_BUILD_NO_VENDOR_DEBUGPY=1')
    check('scratch manifest names the remedy', (m.pythonDebugger?.remedy ?? '').includes('fetch-debugpy'), 'the pythonDebugger remedy built by build.ts must name fetch-debugpy')
    check('scratch dist ships NO vendor tree', !existsSync(join(scratch, 'vendor', 'debugpy')), 'build.ts must skip copying the debugpy tree under MERCURY_BUILD_NO_VENDOR_DEBUGPY=1')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ ALL DEBUGPY VENDOR CHECKS PASS')
  process.exit(0)
}
console.log(` ❌ ${failures} CHECK(S) FAILED`)
process.exit(1)
