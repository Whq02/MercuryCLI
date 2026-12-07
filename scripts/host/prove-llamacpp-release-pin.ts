import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

type PinnedFile = { name: string; url: string; bytes: number; sha256: string }
type PinnedAsset = PinnedFile & { runtime?: PinnedFile; glibc?: string }
type ReleaseRecord = { address: string; read: string; tag_name: string; target_commitish: string; published_at: string; assets: { name: string; size: number; digest: string; browser_download_url: string }[] }

const root = resolve(import.meta.dir, '../..')
const { LLAMACPP_RELEASE, LLAMACPP_RELEASE_ASSETS } = await import('../../src/models/local-engine/server/identity.ts')
const build = LLAMACPP_RELEASE.build
const address = 'https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/' + build
const recordPath = 'scripts/host/fixtures/llama-' + build + '-release.json'
const failureHint = ' · set LLAMACPP_RELEASE and LLAMACPP_RELEASE_ASSETS in src/models/local-engine/server/identity.ts to what the release publishes; when the pin moves, read ' + address + ' and keep its tag_name, target_commitish, published_at and each pinned asset\'s name, size, digest and browser_download_url, with that address and the time read, in ' + recordPath
let checks = 0
const check = (name: string, value: unknown, detail = '', hint = failureHint) => { assert.ok(value, name + (detail ? ' · ' + detail : '') + hint); checks++; console.log('PASS ' + name) }

function pinnedFiles(assets: Record<string, PinnedAsset>): [string, PinnedFile][] {
  return Object.entries(assets).flatMap(([build, asset]): [string, PinnedFile][] => {
    const field = "LLAMACPP_RELEASE_ASSETS['" + build + "']"
    return asset.runtime === undefined ? [[field, asset]] : [[field, asset], [field + '.runtime', asset.runtime]]
  })
}

function releaseProblems(release: { build: string; commit: string }, assets: Record<string, PinnedAsset>, record: ReleaseRecord): string[] {
  const problems: string[] = []
  if (record.tag_name !== release.build) problems.push('identity.ts pins llama.cpp ' + release.build + ' but the record is of release ' + record.tag_name)
  if (record.target_commitish !== release.commit) problems.push('identity.ts pins llama.cpp commit ' + release.commit + ' but release ' + record.tag_name + ' names ' + record.target_commitish)
  for (const [field, asset] of pinnedFiles(assets)) {
    const published = record.assets.find(row => row.name === asset.name)
    if (!published) { problems.push(field + ' names ' + asset.name + ', which release ' + record.tag_name + ' does not publish'); continue }
    if (asset.url !== published.browser_download_url) problems.push(field + '.url is ' + asset.url + ' but release ' + record.tag_name + ' serves ' + asset.name + ' from ' + published.browser_download_url)
    if (asset.bytes !== published.size) problems.push(field + '.bytes is ' + asset.bytes + ' but release ' + record.tag_name + ' publishes ' + asset.name + ' at ' + published.size + ' bytes')
    if ('sha256:' + asset.sha256 !== published.digest) problems.push(field + '.sha256 is ' + asset.sha256 + ' but release ' + record.tag_name + ' publishes ' + published.digest + ' for ' + asset.name)
  }
  return problems
}

check('a recorded copy of release ' + build + ' is kept in ' + recordPath, existsSync(join(root, recordPath)))
const record = JSON.parse(readFileSync(join(root, recordPath), 'utf8')) as ReleaseRecord
check('the record names where and when it was read, and holds exactly the assets identity.ts pins', record.address === address && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(record.read) && record.assets.length === pinnedFiles(LLAMACPP_RELEASE_ASSETS).length && record.assets.every(row => /^sha256:[0-9a-f]{64}$/.test(row.digest) && Number.isSafeInteger(row.size) && row.size > 0), JSON.stringify({ address: record.address, read: record.read, assets: record.assets.map(row => row.name) }))
const problems = releaseProblems(LLAMACPP_RELEASE, LLAMACPP_RELEASE_ASSETS, record)
check('identity.ts pins llama.cpp ' + build + ' at the commit its tag names, and each pinned asset\'s name, address, size and sha256 are what that release publishes', problems.length === 0, problems.join('; '))

const zip = LLAMACPP_RELEASE_ASSETS['win32-x64-cpu']
const tarball = LLAMACPP_RELEASE_ASSETS['darwin-arm64-metal']
const cuda = LLAMACPP_RELEASE_ASSETS['linux-x64-cuda-13.5']
const lastDigit = zip.sha256.at(-1) === '0' ? '1' : '0'
const changedDigest = zip.sha256.slice(0, -1) + lastDigit
const changed = releaseProblems(LLAMACPP_RELEASE, { ...LLAMACPP_RELEASE_ASSETS, 'win32-x64-cpu': { ...zip, sha256: changedDigest }, 'darwin-arm64-metal': { ...tarball, bytes: tarball.bytes + 1 } }, record)
check('one digit changed in a pinned sha256 or size is refused, naming the field, both values and the asset', changed.join('\n') === "LLAMACPP_RELEASE_ASSETS['darwin-arm64-metal'].bytes is " + (tarball.bytes + 1) + ' but release ' + build + ' publishes ' + tarball.name + ' at ' + tarball.bytes + " bytes\nLLAMACPP_RELEASE_ASSETS['win32-x64-cpu'].sha256 is " + changedDigest + ' but release ' + build + ' publishes sha256:' + zip.sha256 + ' for ' + zip.name, changed.join('; '))
const runtimeChanged = releaseProblems(LLAMACPP_RELEASE, { 'linux-x64-cuda-13.5': { ...cuda, runtime: { ...cuda.runtime, bytes: cuda.runtime.bytes + 1 } } }, record)
check('the CUDA runtime that is unpacked beside a build is held to the release as the build is', runtimeChanged.join('\n') === "LLAMACPP_RELEASE_ASSETS['linux-x64-cuda-13.5'].runtime.bytes is " + (cuda.runtime.bytes + 1) + ' but release ' + build + ' publishes ' + cuda.runtime.name + ' at ' + cuda.runtime.bytes + ' bytes', runtimeChanged.join('; '))
const renamed = zip.name.replace('win-cpu-x64', 'win-cpu-arm64x')
check('an asset the release does not publish is refused by name', releaseProblems(LLAMACPP_RELEASE, { 'win32-x64-cpu': { ...zip, name: renamed } }, record).join('\n') === "LLAMACPP_RELEASE_ASSETS['win32-x64-cpu'] names " + renamed + ', which release ' + build + ' does not publish')
const moved = { build: 'b' + (Number(build.slice(1)) + 1), commit: 'f'.repeat(40) }
check('a pin moved without a record of its release is refused: the release and the commit are both named', releaseProblems(moved, {}, record).join('\n') === 'identity.ts pins llama.cpp ' + moved.build + ' but the record is of release ' + build + '\nidentity.ts pins llama.cpp commit ' + moved.commit + ' but release ' + build + ' names ' + LLAMACPP_RELEASE.commit)

const { archiveGlibc, elfVersionNeeds, glibcProblems, linuxFiles } = await import('./read-llamacpp-glibc.ts')
type GlibcRecord = import('./read-llamacpp-glibc.ts').GlibcRecord
const glibcPath = 'scripts/host/fixtures/llama-' + build + '-glibc.json'
const glibcHint = ' · run bun scripts/host/read-llamacpp-glibc.ts: it downloads each Linux archive identity.ts pins, checks its size and sha256, reads the newest glibc version its ELF files name and writes ' + glibcPath + '; then set glibc on each Linux row of LLAMACPP_RELEASE_ASSETS in src/models/local-engine/server/identity.ts to what it printed'
check('a record of the glibc each pinned Linux archive needs is kept in ' + glibcPath, existsSync(join(root, glibcPath)), '', glibcHint)
const glibcRecord = JSON.parse(readFileSync(join(root, glibcPath), 'utf8')) as GlibcRecord
const linux = linuxFiles(LLAMACPP_RELEASE_ASSETS)
const needs = glibcProblems(LLAMACPP_RELEASE_ASSETS, glibcRecord, build)
check('each Linux row carries the newest glibc its own files name, a CUDA build with its runtime; the reading is of the very bytes the row pins, by their sha256; no macOS or Windows row carries one', needs.length === 0 && linux.length > 0 && Object.keys(glibcRecord.archives).length === linux.flatMap(row => row.files).length && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(glibcRecord.read), needs.join('; '), glibcHint)
const arm: PinnedAsset = LLAMACPP_RELEASE_ASSETS['linux-arm64-cpu']
const bare: PinnedAsset = { name: arm.name, url: arm.url, bytes: arm.bytes, sha256: arm.sha256 }
const lowered = glibcProblems({ 'linux-arm64-cpu': { ...arm, glibc: '2.36' } }, glibcRecord, build)
const unset = glibcProblems({ 'linux-arm64-cpu': bare }, glibcRecord, build)
check('a need lowered on a row, or left off it, is refused: the field, what it says and what the files need', lowered.join('\n') === "LLAMACPP_RELEASE_ASSETS['linux-arm64-cpu'].glibc is 2.36 but the files of " + arm.name + ' need glibc ' + arm.glibc && unset.join('\n') === "LLAMACPP_RELEASE_ASSETS['linux-arm64-cpu'].glibc is not set but the files of " + arm.name + ' need glibc ' + arm.glibc, [...lowered, ...unset].join('; '), glibcHint)
const repinned = glibcProblems({ 'linux-arm64-cpu': { ...arm, sha256: changedDigest } }, glibcRecord, build)
const elsewhere = glibcProblems({ 'win32-x64-cpu': { ...zip, glibc: '2.38' } }, glibcRecord, build)
check('a row whose archive moved since the reading is refused until it is read again, and so is a need on a build that is not for Linux', repinned.join('\n') === "LLAMACPP_RELEASE_ASSETS['linux-arm64-cpu'] pins " + arm.name + ' at sha256 ' + changedDigest + ' but its glibc was read from ' + arm.sha256 && elsewhere.join('\n') === "LLAMACPP_RELEASE_ASSETS['win32-x64-cpu'].glibc is 2.38 on a build that is not for Linux" && glibcProblems({}, glibcRecord, moved.build).join('\n') === 'identity.ts pins llama.cpp ' + moved.build + ' but the glibc record is of ' + build, [...repinned, ...elsewhere].join('; '), glibcHint)

function elfNaming(needs: [string, string[]][]): Buffer {
  const strings = ['']
  const at = (text: string): number => { strings.push(text); return Buffer.byteLength(strings.slice(0, -1).join('\0')) + 1 }
  const entries = needs.map(([file, versions], index) => {
    const head = Buffer.alloc(16)
    head.writeUInt16LE(1, 0)
    head.writeUInt16LE(versions.length, 2)
    head.writeUInt32LE(at(file), 4)
    head.writeUInt32LE(16, 8)
    head.writeUInt32LE(index === needs.length - 1 ? 0 : 16 + versions.length * 16, 12)
    return Buffer.concat([head, ...versions.map((version, order) => { const aux = Buffer.alloc(16); aux.writeUInt32LE(at(version), 8); aux.writeUInt32LE(order === versions.length - 1 ? 0 : 16, 12); return aux })])
  })
  const table = Buffer.from(strings.join('\0') + '\0', 'latin1')
  const verneed = Buffer.concat(entries)
  const header = Buffer.alloc(64)
  header.writeUInt32BE(0x7f454c46, 0)
  header[4] = 2
  header[5] = 1
  header.writeBigUInt64LE(BigInt(64 + table.length + verneed.length), 0x28)
  header.writeUInt16LE(64, 0x3a)
  header.writeUInt16LE(3, 0x3c)
  const section = (type: number, offset: number, link: number, info: number): Buffer => { const row = Buffer.alloc(64); row.writeUInt32LE(type, 4); row.writeBigUInt64LE(BigInt(offset), 24); row.writeUInt32LE(link, 40); row.writeUInt32LE(info, 44); return row }
  return Buffer.concat([header, table, verneed, section(0, 0, 0, 0), section(3, 64, 0, 0), section(0x6ffffffe, 64 + table.length, 1, needs.length)])
}
function tarOf(files: Record<string, Buffer>): Buffer {
  return Buffer.concat([...Object.entries(files).flatMap(([name, data]) => { const head = Buffer.alloc(512); head.write(name, 0, 'latin1'); head.write(data.length.toString(8).padStart(11, '0'), 124, 'latin1'); head[156] = 0x30; return [head, data, Buffer.alloc((512 - (data.length % 512)) % 512)] }), Buffer.alloc(1024)])
}
const server = elfNaming([['libc.so.6', ['GLIBC_2.17', 'GLIBC_2.38', 'GLIBC_2.4']], ['libstdc++.so.6', ['GLIBCXX_3.4.32']]])
const older = elfNaming([['libc.so.6', ['GLIBC_2.34', 'GLIBC_2.2.5']]])
const packed = archiveGlibc(gzipSync(tarOf({ 'llama/llama-server': server, 'llama/libggml-base.so': older, 'llama/LICENSE': Buffer.from('not an ELF file') })))
check('the reader takes the version needs out of an ELF file made here and names the newest glibc among every ELF file of an archive, by number and not by spelling (2.38 over 2.4), a file that is not ELF passed over', JSON.stringify(elfVersionNeeds(server)) === JSON.stringify(['GLIBC_2.17', 'GLIBC_2.38', 'GLIBC_2.4', 'GLIBCXX_3.4.32']) && elfVersionNeeds(Buffer.from('not an ELF file at all, only sixty-four bytes of ordinary text here')) === undefined && packed.elf === 2 && packed.glibc === '2.38', JSON.stringify({ needs: elfVersionNeeds(server), packed }), ' · mend elfVersionNeeds or archiveGlibc in scripts/host/read-llamacpp-glibc.ts')
console.log('LLAMACPP RELEASE PIN GREEN · ' + checks + ' checks; llama.cpp ' + build + ' (' + LLAMACPP_RELEASE.commit.slice(0, 7) + ') and the ' + pinnedFiles(LLAMACPP_RELEASE_ASSETS).length + ' files of ' + Object.keys(LLAMACPP_RELEASE_ASSETS).length + ' builds as GitHub published them, read from ' + record.address + ' at ' + record.read)
