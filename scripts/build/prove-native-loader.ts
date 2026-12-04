#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { builtNativeManifest, builtNativePackDir, cpuFloorInChild, loadPacksInChild, NATIVE_PACK_DIR_FLAG, nativePackNotExpected, nativePackOfOneFile, nativePackWith, nativePackWithout, nativeStandInPack } from '../lib/nativePackFixture.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { cpuFloorRoadWords, seedCpuFloorProbeForTest } from '../../src/platform/native/cpuFloor.ts'
import { loadNativePack, nativeCpuFloor, nativeExportsEverywhere, nativePackAbsentPrefix, resolveNativePack } from '../../src/platform/native/loader.ts'
import { NATIVE_BUILD_COMMAND, NATIVE_PACKS, nativeBuildCommandFor, nativePlatform, type NativePack } from '../../src/platform/native/pack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const PLATFORM = nativePlatform()
const LOADER_FIX = 'src/platform/native/loader.ts'
const BUILD_FIX = `scripts/vendor/build-native.ts (then ${NATIVE_BUILD_COMMAND})`
delete process.env[NATIVE_PACK_DIR_FLAG]

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 600)}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
function finish(): never {
  console.log(failures === 0 ? '\nprove-native-loader: green' : `\nprove-native-loader: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
const noteOf = (answer: { state: string; note?: string }): string => (answer.state === 'unavailable' ? (answer.note ?? '') : `state ${answer.state}`)
const unusable = (dir: string, pack: NativePack): ReturnType<typeof resolveNativePack> => {
  process.env[NATIVE_PACK_DIR_FLAG] = dir
  try {
    return resolveNativePack(pack)
  } finally {
    delete process.env[NATIVE_PACK_DIR_FLAG]
  }
}

const ONE_CALL: { [P in NativePack]: (addon: NonNullable<Extract<ReturnType<typeof loadNativePack<P>>, { state: 'ok' }>['addon']>) => unknown } = {
  tty: addon => addon.ownProcessGroup(),
  embed: addon => addon.packVersion(),
  desktop: addon => addon.packVersion(),
  voice: addon => addon.packVersion(),
  whisper: addon => addon.packVersion(),
}

console.log('§1 one loader opens the native library, and each pack answers one call')
const manifest = builtNativeManifest()
const excused = manifest === null ? nativePackNotExpected(spawnSync('cargo', ['--version'], { encoding: 'utf8' }).status === 0) : null
if (excused !== null) {
  console.log(`  [SKIP] no native pack stands at ${builtNativePackDir()} and ${excused.because}: the loader is proved on built files, so this host proves nothing here; ${excused.then}`)
  process.exit(0)
}
check(`a native pack stands at vendor/native/${PLATFORM}`, manifest !== null, `${builtNativePackDir()} holds no readable manifest`, BUILD_FIX)
if (manifest === null) finish()
const listed = (pack: NativePack): boolean => manifest.files.some(file => file.packs.includes(pack))
for (const pack of ['tty', 'embed', 'desktop'] as const) check(`the pack lists ${pack}`, listed(pack), manifest.files.map(file => `${file.file}: ${file.packs.join('+')}`).join(' · '), BUILD_FIX)
const files = new Map<NativePack, string>()
for (const pack of NATIVE_PACKS) {
  const load = loadNativePack(pack)
  if (!listed(pack)) {
    check(`${pack} is not built here, and the loader says so in its own sentence`, load.state === 'unavailable' && load.note.startsWith(nativePackAbsentPrefix(pack)) && load.note.endsWith('was built without it'), noteOf(load), LOADER_FIX)
    continue
  }
  let answer: unknown
  let threw = ''
  if (load.state === 'ok') {
    files.set(pack, load.file)
    try {
      answer = (ONE_CALL[pack] as (addon: unknown) => unknown)(load.addon)
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error)
    }
  }
  check(`${pack} loads through loadNativePack and answers one call`, load.state === 'ok' && threw === '' && answer !== undefined, load.state === 'ok' ? `the call ${threw ? `threw ${threw}` : `answered ${JSON.stringify(answer)}`}` : load.note, LOADER_FIX)
  check(`${pack} is loaded once: a second ask answers the same record`, loadNativePack(pack) === load, '', LOADER_FIX)
}
process.env[NATIVE_PACK_DIR_FLAG] = join(ROOT, 'no-such-native-pack')
const elsewhere = loadNativePack('tty')
check('under a pin that holds no pack the same ask is refused, naming the pin', elsewhere.state === 'unavailable' && elsewhere.note.startsWith(`${NATIVE_PACK_DIR_FLAG} is unusable (`), noteOf(elsewhere), 'loadNativePack in src/platform/native/loader.ts')
delete process.env[NATIVE_PACK_DIR_FLAG]
const mainLoad = loadNativePack('tty')
check('with the pin gone the first record answers again', mainLoad.state === 'ok' && mainLoad.file === files.get('tty') && loadNativePack('tty') === mainLoad, noteOf(mainLoad), 'loadNativePack in src/platform/native/loader.ts')
const embedLoad = loadNativePack('embed')
seedCpuFloorProbeForTest({ state: 'unmet', via: 'flags', missing: ['avx2'] })
const below = loadNativePack('embed')
seedCpuFloorProbeForTest(null)
check('a CPU floor read as unmet after a pack has loaded refuses that pack, and the hand-back in the same file still answers', embedLoad.state === 'ok' && below.state === 'unavailable' && below.note.includes('AVX2') && loadNativePack('tty') === mainLoad, noteOf(below), 'loadNativePack in src/platform/native/loader.ts')
check('the refusal is not kept: with the floor met again the same record answers', loadNativePack('embed') === embedLoad, noteOf(loadNativePack('embed')), 'loadNativePack in src/platform/native/loader.ts')
check('the hand-back and embeddings share the main file, and desktop has its own', files.get('tty') !== undefined && files.get('tty') === files.get('embed') && files.get('desktop') !== files.get('tty'), [...files].map(([pack, file]) => `${pack}=${file}`).join(' · '), BUILD_FIX)

const vendoredNode = (): string | null => {
  for (const rel of [join('bin', 'node'), 'node.exe', 'node']) {
    const candidate = join(ROOT, 'vendor', 'node', 'extracted', `${process.platform}-${process.arch}`, rel)
    if (existsSync(candidate)) return candidate
  }
  return null
}
const NODE = vendoredNode() ?? 'node'
const inNode = (script: string, args: string[]): { status: number | null; out: string; err: string } => {
  const res = spawnSync(NODE, ['-e', script, ...args], { encoding: 'utf8', timeout: 60_000 })
  return { status: res.status, out: (res.stdout ?? '').trim(), err: (res.stderr ?? '').trim() }
}
const says = "const m = { exports: {} }; process.dlopen(m, process.argv[1]); console.log(JSON.stringify({ keys: Object.keys(m.exports).sort(), packs: m.exports.packs(), version: m.exports.version() }))"
for (const entry of manifest.files) {
  const told = inNode(says, [join(builtNativePackDir(), entry.file)])
  const said = told.status === 0 ? (JSON.parse(told.out) as { keys: string[]; packs: string[]; version: string }) : null
  check(
    `Node opens ${entry.file}, and it holds the packs the manifest lists for it and no other`,
    said !== null && [...said.packs].sort().join() === [...entry.packs].sort().join() && said.keys.join() === ['packs', 'version', ...entry.packs].sort().join(),
    said === null ? `${NODE}: status ${String(told.status)} ${told.err.split('\n').slice(-1)[0]}` : JSON.stringify(said),
    BUILD_FIX,
  )
}

console.log('§2 the pinned folder, a folder with a space in its name, and a pack that lists some packs (each loaded in a child, so the folder can be removed after)')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'native-loader-')))
const empty = join(scratch, 'empty')
mkdirSync(empty)
for (const pack of NATIVE_PACKS) {
  const answer = unusable(empty, pack)
  check(`an empty ${NATIVE_PACK_DIR_FLAG} answers ${pack} unavailable and names the pin`, answer.state === 'unavailable' && answer.note.startsWith(`${NATIVE_PACK_DIR_FLAG} is unusable (`), noteOf(answer), LOADER_FIX)
}
const odd = nativePackWith(NATIVE_PACKS, join(scratch, process.platform === 'win32' ? 'dir with space é' : 'dir with space?1'))
const fromOdd = loadPacksInChild(odd, ['tty']).tty
check('the library loads from a folder whose name holds a space and a character a URL would mangle', fromOdd?.state === 'ok' && fromOdd.answered && fromOdd.source === 'override' && fromOdd.file.startsWith(odd), JSON.stringify(fromOdd), LOADER_FIX)
const some = nativePackWithout(['desktop'], join(scratch, 'no-desktop'))
const withoutDesktop = loadPacksInChild(some, ['desktop', 'tty'])
check(
  'a pack that lists no desktop answers the desktop absent in its own sentence, and the hand-back still loads',
  withoutDesktop.tty?.state === 'ok' && withoutDesktop.desktop?.state === 'unavailable' && withoutDesktop.desktop.note === `${nativePackAbsentPrefix('desktop')}${PLATFORM}: the native pack at ${some} was built without it`,
  JSON.stringify(withoutDesktop),
  LOADER_FIX,
)

console.log('§3 a file that cannot serve is refused with what to do')
const broken = join(scratch, 'broken.node')
writeFileSync(broken, 'not a library')
const notLibrary = loadPacksInChild(nativePackOfOneFile(broken, ['tty'], join(scratch, 'not-a-library')), ['tty']).tty
check('a file that is not a library is refused, with the load error and the build command', notLibrary?.state === 'unavailable' && notLibrary.note.includes('failed to load: ') && notLibrary.note.endsWith(`rebuild it: ${NATIVE_BUILD_COMMAND}`), JSON.stringify(notLibrary), LOADER_FIX)
const mainFile = files.get('tty')
if (mainFile !== undefined) {
  const wrongPack = loadPacksInChild(nativePackOfOneFile(mainFile, ['desktop'], join(scratch, 'wrong-pack')), ['desktop']).desktop
  check('a file listed for a pack it does not hold is refused, naming the pack', wrongPack?.state === 'unavailable' && wrongPack.note.includes('holds no desktop namespace') && wrongPack.note.endsWith(`rebuild it: ${nativeBuildCommandFor('desktop')}`), JSON.stringify(wrongPack), LOADER_FIX)
}
const goneFile = manifest.files.find(file => file.packs.includes('desktop'))
if (goneFile !== undefined) {
  const holed = nativePackWith(NATIVE_PACKS, join(scratch, 'one-file-gone'))
  rmSync(join(holed, goneFile.file))
  const answer = loadPacksInChild(holed, ['desktop', 'tty', 'embed'])
  check(
    'with one file gone from the folder, the packs in the other files load and the pack in that file names it',
    answer.tty?.state === 'ok' && answer.embed?.state === 'ok' && answer.desktop?.state === 'unavailable' && answer.desktop.note === `the manifest at ${holed} names ${goneFile.file} but the file is absent`,
    JSON.stringify(answer),
    'resolveNativePack in src/platform/native/loader.ts',
  )
}
const everywhere = nativeExportsEverywhere('desktop')
const standInSource = (names: readonly string[]): string => `module.exports = {}\nfor (const name of ${JSON.stringify(names)}) module.exports[name] = () => 'stand-in'\n`
const whole = loadPacksInChild(nativeStandInPack({ desktop: standInSource(everywhere) }, join(scratch, 'stand-in')), ['desktop', 'tty'])
check(
  'a proof\'s stand-in written in JavaScript serves a pack when it holds every function all three systems build, and the packs it leaves out are absent',
  whole.desktop?.state === 'ok' && whole.desktop.answered && whole.tty?.state === 'unavailable' && whole.tty.note.endsWith('was built without it'),
  JSON.stringify(whole),
  'openNativeFile in src/platform/native/open.ts, or exportRefusal in src/platform/native/loader.ts',
)
const short = loadPacksInChild(nativeStandInPack({ desktop: standInSource(everywhere.slice(1)) }, join(scratch, 'stand-in-short')), ['desktop']).desktop
check('a stand-in that lacks one of them is refused, naming the function', short?.state === 'unavailable' && short.note.includes(`exports no ${everywhere[0]}()`), JSON.stringify(short), 'exportRefusal in src/platform/native/loader.ts')

const late = join(scratch, 'late')
mkdirSync(late)
process.env[NATIVE_PACK_DIR_FLAG] = late
const absent = loadNativePack('desktop')
nativeStandInPack({ desktop: standInSource(everywhere) }, late)
const arrived = loadNativePack('desktop')
const again = loadNativePack('desktop')
delete process.env[NATIVE_PACK_DIR_FLAG]
check(
  'a pack that arrives where none stood is loaded at the next ask in the same process, and kept from then on',
  absent.state === 'unavailable' && arrived.state === 'ok' && arrived.dir === late && again === arrived,
  `before: ${noteOf(absent)} · after: ${noteOf(arrived)}`,
  'loadNativePack in src/platform/native/loader.ts keeps an answer only once a file was opened',
)

console.log('§4 a second open in one process')
if (mainFile !== undefined) {
  const twice = [
    "const { Worker } = require('node:worker_threads')",
    'const open = file => { const m = { exports: {} }; process.dlopen(m, file); return m.exports }',
    'const main = open(process.argv[1])',
    'const first = main.embed.packVersion()',
    "const worker = new Worker(\"const { parentPort, workerData } = require('node:worker_threads'); const m = { exports: {} }; process.dlopen(m, workerData); parentPort.postMessage(m.exports.embed.packVersion())\", { eval: true, workerData: process.argv[1] })",
    "worker.once('message', inWorker => worker.once('exit', code => console.log(JSON.stringify({ first, inWorker, code, after: main.embed.packVersion() }))))",
  ].join('\n')
  const told = inNode(twice, [mainFile])
  const said = told.status === 0 && told.out.startsWith('{') ? (JSON.parse(told.out) as { first: string; inWorker: string; code: number; after: string }) : null
  check('a worker opens the main file after the main thread did, and both go on answering', said !== null && said.code === 0 && said.first !== '' && said.inWorker === said.first && said.after === said.first, said === null ? `${NODE}: status ${String(told.status)} ${told.err.split('\n').slice(-1)[0]}` : JSON.stringify(said), LOADER_FIX)
}

console.log('§5 the CPU floor: a file that holds the transcriber is asked in a helper, any other in this process')
const WINDOWS_X64 = { arch: 'x64', platform: 'win32' }
const embedFloor = nativeCpuFloor('embed', WINDOWS_X64)
check('where the system keeps no flag list, the embedder\'s floor is read from the main file in this process', embedFloor.state === 'met' && embedFloor.via === 'library', JSON.stringify(embedFloor), 'floorOf in src/platform/native/loader.ts')
check('and its road reads so', cpuFloorRoadWords(embedFloor, 'x64') === 'x86-64 with AVX2, FMA and F16C — met, read from the CPU by the native library', cpuFloorRoadWords(embedFloor, 'x64'), 'cpuFloorRoadWords in src/platform/native/cpuFloor.ts')
if (listed('whisper')) {
  const whisperFloor = nativeCpuFloor('whisper', WINDOWS_X64)
  check('there the transcriber\'s floor is read by loading its file in a helper process', whisperFloor.state === 'met' && whisperFloor.via === 'helper', JSON.stringify(whisperFloor), 'floorOf in src/platform/native/loader.ts')
}
const noWhisper = cpuFloorInChild(nativePackWithout(['whisper'], join(scratch, 'no-whisper')), 'embed', WINDOWS_X64)
check('a pack with no transcriber file still answers the embedder\'s floor', noWhisper.state === 'met' && noWhisper.via === 'library', JSON.stringify(noWhisper), 'floorOf in src/platform/native/loader.ts')
if (mainFile !== undefined) {
  const beside = cpuFloorInChild(nativePackOfOneFile(mainFile, ['embed', 'whisper'], join(scratch, 'embed-beside-whisper')), 'embed', WINDOWS_X64)
  check('were the embedder put in one file with the transcriber, its floor would go through the helper too', beside.state === 'met' && beside.via === 'helper', JSON.stringify(beside), 'floorOf in src/platform/native/loader.ts')
}

removeScratch(scratch)
finish()
