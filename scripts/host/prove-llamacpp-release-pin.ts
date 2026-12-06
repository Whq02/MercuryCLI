import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

type PinnedFile = { name: string; url: string; bytes: number; sha256: string }
type PinnedAsset = PinnedFile & { runtime?: PinnedFile }
type ReleaseRecord = { address: string; read: string; tag_name: string; target_commitish: string; published_at: string; assets: { name: string; size: number; digest: string; browser_download_url: string }[] }

const root = resolve(import.meta.dir, '../..')
const { LLAMACPP_RELEASE, LLAMACPP_RELEASE_ASSETS } = await import('../../src/models/local-engine/server/identity.ts')
const build = LLAMACPP_RELEASE.build
const address = 'https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/' + build
const recordPath = 'scripts/host/fixtures/llama-' + build + '-release.json'
const failureHint = ' · set LLAMACPP_RELEASE and LLAMACPP_RELEASE_ASSETS in src/models/local-engine/server/identity.ts to what the release publishes; when the pin moves, read ' + address + ' and keep its tag_name, target_commitish, published_at and each pinned asset\'s name, size, digest and browser_download_url, with that address and the time read, in ' + recordPath
let checks = 0
const check = (name: string, value: unknown, detail = '') => { assert.ok(value, name + (detail ? ' · ' + detail : '') + failureHint); checks++; console.log('PASS ' + name) }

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
console.log('LLAMACPP RELEASE PIN GREEN · ' + checks + ' checks; llama.cpp ' + build + ' (' + LLAMACPP_RELEASE.commit.slice(0, 7) + ') and the ' + pinnedFiles(LLAMACPP_RELEASE_ASSETS).length + ' files of ' + Object.keys(LLAMACPP_RELEASE_ASSETS).length + ' builds as GitHub published them, read from ' + record.address + ' at ' + record.read)
