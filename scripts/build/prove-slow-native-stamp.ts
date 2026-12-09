#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { builtNativeManifest, builtNativePackDir, copyBuiltBundle, keepLinkedScratch, nativePackNotExpected } from '../lib/nativePackFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { scratchHome } from '../lib/runnerHost.ts'
import { readNativeStamp, stampNativeFile } from '../vendor/nativeStamp.ts'
import { NATIVE_BUILD_COMMAND, NATIVE_PACK_PATH, nativePackDirFor, nativePlatform, readNativeManifest } from '../../src/platform/native/pack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const STAMP_FIX = 'scripts/vendor/nativeStamp.ts, or the slot in native/crates/napi/src/stamp.rs'

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 600)}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
function finish(): never {
  console.log(failures === 0 ? '\nprove-native-stamp: green' : `\nprove-native-stamp: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

const manifest = builtNativeManifest()
const excused = manifest === null ? nativePackNotExpected(spawnSync('cargo', ['--version'], { encoding: 'utf8' }).status === 0) : null
if (excused !== null) {
  console.log(`  [SKIP] no native pack stands at ${builtNativePackDir()} and ${excused.because}: the stamp is proved on built files, so this host proves nothing here; ${excused.then}`)
  process.exit(0)
}
check('a native pack stands in this checkout', manifest !== null, `${builtNativePackDir()} holds no readable manifest`, `build it: ${NATIVE_BUILD_COMMAND}`)
if (manifest === null) finish()
const made = mkdtempSync(join(tmpdir(), 'native-stamp-'))
const scratch = realpathSync(made)
const vendoredNode = (): string | null => {
  for (const rel of [join('bin', 'node'), 'node.exe', 'node']) {
    const candidate = join(ROOT, 'vendor', 'node', 'extracted', `${process.platform}-${process.arch}`, rel)
    if (existsSync(candidate)) return candidate
  }
  return null
}
const NODE = vendoredNode() ?? 'node'
const versionOf = (file: string): string => {
  const res = spawnSync(NODE, ['-e', 'const m = { exports: {} }; process.dlopen(m, process.argv[1]); process.stdout.write("says " + JSON.stringify(m.exports.version()))', file], { encoding: 'utf8', timeout: 60_000 })
  return res.status === 0 ? (res.stdout ?? '') : `status ${String(res.status)} signal ${String(res.signal)} ${(res.stderr ?? '').trim().split('\n').slice(-1)[0]}`
}

console.log('§1 a built file is stamped with no cargo run, and says its stamp')
for (const entry of manifest.files) {
  const copy = join(scratch, entry.file)
  copyFileSync(join(builtNativePackDir(), entry.file), copy)
  check(`${entry.file} in the checkout is unstamped`, readNativeStamp(copy) === '', `it reads ${JSON.stringify(readNativeStamp(copy))}`, 'scripts/vendor/build-native.ts never stamps: build.ts stamps the copy it puts beside the bundle')
  const first = stampNativeFile(copy, '1.1.3')
  check(`${entry.file} takes the stamp 1.1.3`, first.ok && readNativeStamp(copy) === '1.1.3', first.ok ? `it reads ${JSON.stringify(readNativeStamp(copy))}` : first.why, STAMP_FIX)
  check(`Node opens the stamped ${entry.file} and its version() says 1.1.3`, versionOf(copy) === 'says "1.1.3"', versionOf(copy), STAMP_FIX)
  const longer = stampNativeFile(copy, '1.1.4-rc.1')
  const shorter = stampNativeFile(copy, '2.0.0')
  check(`${entry.file} is stamped again, and a shorter stamp leaves nothing of the longer one`, longer.ok && shorter.ok && versionOf(copy) === 'says "2.0.0"', versionOf(copy), STAMP_FIX)
  if (process.platform === 'darwin') {
    const verified = spawnSync('codesign', ['--verify', copy], { encoding: 'utf8' })
    check(`the stamped ${entry.file} carries a signature that verifies`, verified.status === 0, (verified.stderr ?? '').trim(), STAMP_FIX)
  }
}

console.log('§2 what cannot be stamped is refused and left as it was')
const plain = join(scratch, 'plain.node')
writeFileSync(plain, 'not a library')
const noSlot = stampNativeFile(plain, '1.1.3')
check('a file with no stamp slot is refused with the build command', !noSlot.ok && noSlot.why.includes('holds 0 stamp slots') && noSlot.why.endsWith(NATIVE_BUILD_COMMAND), noSlot.ok ? 'it was stamped' : noSlot.why, STAMP_FIX)
const first = join(scratch, manifest.files[0]!.file)
const before = readNativeStamp(first)
const tooLong = stampNativeFile(first, '1'.repeat(64))
check('a stamp of 64 bytes is refused, and the file keeps the stamp it had', !tooLong.ok && tooLong.why.includes('does not fit') && readNativeStamp(first) === before, tooLong.ok ? 'it was stamped' : tooLong.why, STAMP_FIX)

console.log('§3 a built bundle refuses a file beside it that carries another version\'s stamp')
const LOADER_FIX = 'stampRefusal in src/platform/native/loader.ts'
let linksOut = true
let dist: string | null = null
let noDist = ''
try {
  dist = dirname(builtDist())
} catch (error) {
  noDist = error instanceof Error ? error.message : String(error)
}
check('a current bundle stands to be read', dist !== null, noDist)
const shipped = dist === null ? null : readNativeManifest(nativePackDirFor(dist))
const beside = shipped?.files.find(file => file.packs.includes('embed'))
if (dist !== null && (shipped === null || beside === undefined)) {
  console.log(`  [SKIP] the bundle at ${dist} carries no embedder beside it (${NATIVE_PACK_PATH}/${nativePlatform()}), so no file there can carry another stamp`)
} else if (dist !== null && shipped !== null && beside !== undefined) {
  const bundle = join(scratch, 'bundle')
  const copy = copyBuiltBundle(dist, bundle, ['native'])
  cpSync(nativePackDirFor(dist), nativePackDirFor(bundle), { recursive: true })
  const other = shipped.stamp === '0.0.1' ? '0.0.2' : '0.0.1'
  const moved = stampNativeFile(join(nativePackDirFor(bundle), beside.file), other)
  check(`${beside.file} beside a copy of the bundle is stamped ${other}, where the bundle is ${shipped.stamp}`, moved.ok && shipped.stamp !== '', moved.ok ? `the bundle's own stamp reads ${JSON.stringify(shipped.stamp)}` : moved.why, STAMP_FIX)
  const home = scratchHome('native-stamp-home-')
  const ran = spawnSync(nodeBinPath(), [join(bundle, 'mercury.mjs'), 'health', '--json'], { cwd: home.cwd, env: { PATH: process.env.PATH, ...home.env }, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024 })
  let rows: Array<{ id: string; evidence: string }> = []
  try {
    rows = (JSON.parse(ran.stdout ?? '') as { sections: Array<{ checks: Array<{ id: string; evidence: string }> }> }).sections.flatMap(section => section.checks)
  } catch {
    rows = []
  }
  const embedder = rows.find(row => row.id === 'memory-embedder')?.evidence ?? ''
  const voice = rows.find(row => row.id === 'iface-voice')?.evidence ?? ''
  check(
    'health names the file, both versions and what to do, and the embedder falls back to word match',
    embedder.includes(`${beside.file} is stamped ${other} and this is Mercury ${shipped.stamp} — `) && /— (rebuild the bundle: bun run build\.ts|install the complete Mercury archive for this platform)\)/.test(embedder) && embedder.includes('word match only'),
    rows.length === 0 ? `health ended ${String(ran.status)} with no rows: ${(ran.stderr ?? '').trim().split('\n').slice(-2).join(' | ')}` : embedder,
    LOADER_FIX,
  )
  if (shipped.packs.voice !== undefined) check('a pack in a file that was not touched is still found beside the bundle', voice.includes('(beside the bundle)'), voice, LOADER_FIX)
  removeScratch(home.home)
  removeScratch(home.cwd)
  linksOut = copy.unlink()
}

console.log('§4 a scratch folder is left standing when it is kept: one that still holds a link, and one that cannot be removed')
{
  const SUBJECT = join(ROOT, 'scripts', 'build', 'keptScratchSubject.ts')
  const KEEP_FIX = 'keepLinkedScratch in scripts/lib/nativePackFixture.ts, or what scripts/lib/proofScratch.cjs removes when a proof ends'
  const pointed = join(scratch, 'pointed')
  mkdirSync(pointed)
  writeFileSync(join(pointed, 'kept.txt'), 'kept')
  const base = basename(tmpdir()).startsWith('mercury-proof-run.') ? dirname(tmpdir()) : tmpdir()
  const endAs = (mode: 'left' | 'kept' | 'stuck', given: string): { status: number | null; folder: string; out: string; err: string } => {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: base, TEMP: base, TMP: base }
    for (const name of ['MERCURY_SUITE_TMPDIR', 'MERCURY_TMPDIR', 'MERCURY_SUITE_OF_ONE']) delete env[name]
    const child = spawnSync(process.execPath, [SUBJECT, given, mode], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 })
    return { status: child.status, folder: /^FOLDER (.+)$/m.exec(child.stdout ?? '')?.[1] ?? '', out: child.stdout ?? '', err: child.stderr ?? '' }
  }
  const ownRootOf = (folder: string): string => basename(dirname(folder)).startsWith('mercury-proof-run.') ? dirname(folder) : folder
  const ended = (run: { status: number | null; err: string }): string => `status ${String(run.status)}${run.status === 0 ? '' : ` (${/^\w+: .+$/m.exec(run.err)?.[0] ?? run.err.trim().split('\n').slice(-1)[0] ?? ''})`}`
  const left = endAs('left', pointed)
  check('a proof that ends with a link in its scratch and keeps nothing has the folder removed, and what the link points at stands', left.status === 0 && left.folder !== '' && !existsSync(left.folder) && existsSync(join(pointed, 'kept.txt')), `${ended(left)} · ${left.folder} ${existsSync(left.folder) ? 'stands' : 'is gone'} · the file behind the link ${existsSync(join(pointed, 'kept.txt')) ? 'stands' : 'IS GONE'}`, KEEP_FIX)
  const kept = endAs('kept', pointed)
  check('one that keeps the folder ends 0, and the folder, its link and what the link points at all stand', kept.status === 0 && kept.folder !== '' && existsSync(join(kept.folder, 'link', 'kept.txt')) && existsSync(join(pointed, 'kept.txt')), `${ended(kept)} · ${kept.folder} ${existsSync(kept.folder) ? 'stands' : 'is gone'} · the file behind the link ${existsSync(join(pointed, 'kept.txt')) ? 'stands' : 'IS GONE'}`, KEEP_FIX)
  if (kept.folder !== '' && existsSync(kept.folder)) {
    if (process.platform === 'win32') rmdirSync(join(kept.folder, 'link'))
    else unlinkSync(join(kept.folder, 'link'))
    removeScratch(ownRootOf(kept.folder))
  }
  const library = manifest.files.find(file => file.packs.includes('tty')) ?? manifest.files[0]!
  const stuck = endAs('stuck', join(builtNativePackDir(), library.file))
  const refused = stuck.out.includes('could not be removed and is left for the system')
  const stands = stuck.folder !== '' && existsSync(stuck.folder)
  const said = stuck.err.split('\n').filter(line => line.startsWith('proof scratch '))
  if (!refused && !stands && stuck.status === 0 && (process.platform === 'win32' || process.getuid?.() === 0)) {
    console.log(`  [SKIP] this host removed a scratch folder that held a folder of mode 0555 and a library the proof had opened${/^NOT LOADED (.+)$/m.test(stuck.out) ? ` (${/^NOT LOADED (.+)$/m.exec(stuck.out)![0]})` : ''}, so nothing was left to keep: a folder's mode stops its removal on macOS and Linux for every user but root, and an opened library's file stops it on Windows`)
  } else {
    check('a proof that cannot remove its scratch says so once and ends 0, and the folder stands', refused && stands && stuck.status === 0 && said.length === 0, `${ended(stuck)} · it ${refused ? 'said' : 'did not say'} the folder is left · ${stuck.folder} ${stands ? 'stands' : 'is gone'} · stderr about scratch: ${said.join(' | ') || 'none'}`, 'removeOrKeepScratch in scripts/lib/nativePackFixture.ts, or what scripts/lib/proofScratch.cjs removes when a proof ends')
  }
  if (stands) {
    if (existsSync(join(stuck.folder, 'shut'))) chmodSync(join(stuck.folder, 'shut'), 0o755)
    removeScratch(ownRootOf(stuck.folder))
  }
}

if (linksOut) removeScratch(scratch)
else keepLinkedScratch(made)
finish()
