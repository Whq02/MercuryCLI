import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { registerGeneratedAsset, registerOnlyRequested } from '../lib/generated-assets-map.mjs'
import { LLAMACPP_ENGINE_IMAGE, LLAMACPP_ENGINE_SHA } from '../../src/models/hosting/recipes.ts'
import { LLAMACPP_RELEASE } from '../../src/models/local-engine/server/identity.ts'

const root = resolve(import.meta.dir, '../..')
const ASSET = 'assets/host/llamacpp-engine.json'
const DOCKERFILE = 'scripts/host/Dockerfile.llamacpp'
const WORKFLOW = '.github/workflows/engine-image.yml'
const UPSTREAM = 'ggml-org/llama.cpp'
const ARCH_SOURCE = 'src/llama-arch.cpp'
const GGML_SOURCE = 'ggml/include/ggml.h'
const VOCAB_SOURCE = 'src/llama-vocab.cpp'
const BUILDS_FLOOR = 11829
const MANIFEST_ACCEPT = 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
const ROW = {
  assets: ASSET,
  generator: 'bun scripts/host/export-llamacpp-engine.ts',
  check: 'bun scripts/host/export-llamacpp-engine.ts --check',
  sources: 'src/models/local-engine/server/identity.ts src/models/hosting/recipes.ts ' + DOCKERFILE + ' ' + WORKFLOW + ' scripts/host/export-llamacpp-engine.ts',
  build: true,
}
if (registerOnlyRequested(ROW)) process.exit(0)

interface EngineImageStamp { ref: string; digest: string; manifest: string; revision: string; cudaArchitectures: string; created: string; readOn: string; evidence: string }
interface EngineBuilds { floor: number; through: number; architectures: Record<string, number>; preTokenizers: Record<string, number> }
interface EngineTableFile { generatedBy: string; llamacpp: string; build: number; source: string; sourceSha256: string; ggmlSource: string; ggmlSourceSha256: string; vocabSource: string; vocabSourceSha256: string; image?: EngineImageStamp; typeCount: number; types: Record<string, number>; architectures: string[]; preTokenizers: string[]; bpeTokenizers: string[]; tensors: string[]; builds: EngineBuilds }
type EngineSources = { arch: string; ggml: string; vocab: string }
type NameKind = 'architectures' | 'preTokenizers'
interface Manifest { mediaType?: string; manifests?: { digest: string; platform?: { os?: string; architecture?: string } }[]; config?: { digest: string } }

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
const blobUrl = (sha: string, path: string): string => 'https://github.com/' + UPSTREAM + '/blob/' + sha + '/' + path
const rawUrl = (sha: string, path: string): string => 'https://raw.githubusercontent.com/' + UPSTREAM + '/' + sha + '/' + path
const all = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map(match => match[1]!)
const argumentAfter = (flag: string): string | undefined => { const at = process.argv.indexOf(flag); return at >= 0 ? process.argv[at + 1] : undefined }
const readAsset = (): EngineTableFile => JSON.parse(readFileSync(resolve(root, ASSET), 'utf8')) as EngineTableFile
const canonical = (table: EngineTableFile): EngineTableFile => ({ generatedBy: table.generatedBy, llamacpp: table.llamacpp, build: table.build, source: table.source, sourceSha256: table.sourceSha256, ggmlSource: table.ggmlSource, ggmlSourceSha256: table.ggmlSourceSha256, vocabSource: table.vocabSource, vocabSourceSha256: table.vocabSourceSha256, ...(table.image ? { image: table.image } : {}), typeCount: table.typeCount, types: table.types, architectures: table.architectures, preTokenizers: table.preTokenizers, bpeTokenizers: table.bpeTokenizers, tensors: table.tensors, builds: table.builds })
const writeAsset = (table: EngineTableFile): void => { writeFileSync(resolve(root, ASSET), JSON.stringify(canonical(table), null, 2) + '\n'); registerGeneratedAsset(ROW) }

function architecturesOf(archSource: string, ref: string): string[] {
  const architectures = [...archSource.matchAll(/\{\s*LLM_ARCH_([A-Z0-9_]+),\s*"([^"]+)"\s*\}/g)].filter(match => match[1] !== 'UNKNOWN').map(match => match[2]!)
  if (architectures.length < 50) throw new Error(ARCH_SOURCE + ' at ' + ref + ' yielded ' + architectures.length + ' architectures; the source shape changed')
  return [...new Set(architectures)].sort()
}

function preTokenizersOf(vocabSource: string, ref: string): string[] {
  const end = vocabSource.indexOf('unknown pre-tokenizer type')
  const start = end < 0 ? -1 : vocabSource.lastIndexOf('tokenizer_pre.empty()', end)
  const names = start < 0 ? [] : all(vocabSource.slice(start, end), /tokenizer_pre\s*==\s*"([^"]+)"/g)
  if (names.length < 50) throw new Error(VOCAB_SOURCE + ' at ' + ref + ' yielded ' + names.length + ' pre-tokenizers; the source shape changed')
  return [...new Set(names)].sort()
}

function bpeTokenizersOf(vocabSource: string, ref: string): string[] {
  const names: string[] = []
  for (const branch of vocabSource.matchAll(/if \(((?:tokenizer_model == "[^"]+"\s*(?:\|\|\s*)?)+)\) \{\s*type = LLAMA_VOCAB_TYPE_BPE;([\s\S]*?)\n\s*\} else/g)) {
    if (!/tokenizer_pre = "/.test(branch[2]!)) names.push(...all(branch[1]!, /tokenizer_model == "([^"]+)"/g))
  }
  if (!names.includes('gpt2')) throw new Error(VOCAB_SOURCE + ' at ' + ref + ' names no BPE tokenizer that reads its pre-tokenizer; the source shape changed')
  return [...new Set(names)].sort()
}

function engineTableFromSources(sources: EngineSources, sha: string, image?: EngineImageStamp): Omit<EngineTableFile, 'build' | 'builds'> {
  const architectures = architecturesOf(sources.arch, sha)
  const tensors = [...sources.arch.matchAll(/\{\s*LLM_TENSOR_[A-Z0-9_]+,\s*"([^"]+)"\s*\}/g)].map(match => match[1]!.replaceAll('%d', 'N'))
  if (tensors.length < 100) throw new Error(ARCH_SOURCE + ' at ' + sha + ' yielded ' + tensors.length + ' tensor names; the source shape changed')
  const ggmlSource = sources.ggml
  const enumBody = /enum ggml_type \{([\s\S]*?)\};/.exec(ggmlSource)?.[1]
  if (!enumBody) throw new Error(GGML_SOURCE + ' at ' + sha + ' has no enum ggml_type; the source shape changed')
  const types: Record<string, number> = {}
  let typeCount: number | undefined
  for (const match of enumBody.matchAll(/^\s*GGML_TYPE_([A-Z0-9_]+)\s*=\s*(\d+)/gm)) {
    if (match[1] === 'COUNT') typeCount = Number(match[2])
    else types[match[1]!] = Number(match[2])
  }
  const ids = Object.values(types)
  if (typeCount === undefined || ids.length < 30 || Math.max(...ids) >= typeCount) throw new Error(GGML_SOURCE + ' at ' + sha + ' yielded ' + ids.length + ' tensor types and GGML_TYPE_COUNT ' + typeCount + '; the enum shape changed')
  return {
    generatedBy: 'scripts/host/export-llamacpp-engine.ts', llamacpp: sha,
    source: blobUrl(sha, ARCH_SOURCE), sourceSha256: sha256(sources.arch), ggmlSource: blobUrl(sha, GGML_SOURCE), ggmlSourceSha256: sha256(ggmlSource), vocabSource: blobUrl(sha, VOCAB_SOURCE), vocabSourceSha256: sha256(sources.vocab),
    ...(image ? { image } : {}),
    typeCount, types, architectures, preTokenizers: preTokenizersOf(sources.vocab, sha), bpeTokenizers: bpeTokenizersOf(sources.vocab, sha), tensors: [...new Set(tensors)].sort(),
  }
}

async function readSource(ref: string, path: string): Promise<string | undefined> {
  const response = await fetch(rawUrl(ref, path))
  if (response.status === 404) { await response.body?.cancel(); return undefined }
  if (!response.ok) throw new Error('GitHub answered HTTP ' + response.status + ' for ' + rawUrl(ref, path))
  return response.text()
}

async function fetchSources(ref: string): Promise<EngineSources> {
  const read = async (path: string): Promise<string> => {
    const text = await readSource(ref, path)
    if (text === undefined) throw new Error('GitHub answered HTTP 404 for ' + rawUrl(ref, path))
    return text
  }
  return { arch: await read(ARCH_SOURCE), ggml: await read(GGML_SOURCE), vocab: await read(VOCAB_SOURCE) }
}

const KIND_SOURCE: Record<NameKind, string> = { architectures: ARCH_SOURCE, preTokenizers: VOCAB_SOURCE }
const namesOf = (kind: NameKind, source: string, ref: string): string[] => kind === 'architectures' ? architecturesOf(source, ref) : preTokenizersOf(source, ref)

async function firstBuilds(kind: NameKind, names: readonly string[], from: number, through: number, known: Record<string, number>): Promise<Record<string, number>> {
  const seen = new Map<number, string[] | undefined>()
  const at = async (build: number): Promise<string[] | undefined> => {
    if (!seen.has(build)) { const source = await readSource('b' + build, KIND_SOURCE[kind]); seen.set(build, source === undefined ? undefined : namesOf(kind, source, 'b' + build)) }
    return seen.get(build)
  }
  const result: Record<string, number> = {}
  for (const name of names) if (known[name] !== undefined) result[name] = known[name]!
  const open = names.filter(name => result[name] === undefined)
  if (!open.length) return result
  const start = await at(from)
  if (!start) throw new Error('llama.cpp has no release b' + from + ' to read ' + KIND_SOURCE[kind] + ' from')
  for (const name of open) if (start.includes(name)) result[name] = from
  const place = async (lo: number, hi: number, pending: readonly string[]): Promise<void> => {
    if (!pending.length) return
    const mid = Math.floor((lo + hi) / 2)
    let probe: { build: number; names: string[] } | undefined
    for (let step = 0; !probe && (mid - step > lo || mid + step < hi); step++) {
      for (const build of step === 0 ? [mid] : [mid + step, mid - step]) {
        if (probe || build <= lo || build >= hi) continue
        const known = await at(build)
        if (known) probe = { build, names: known }
      }
    }
    if (!probe) { for (const name of pending) result[name] = hi; return }
    const split = probe
    await place(lo, split.build, pending.filter(name => split.names.includes(name)))
    await place(split.build, hi, pending.filter(name => !split.names.includes(name)))
  }
  await place(from, through, open.filter(name => result[name] === undefined))
  return result
}

async function engineTable(sha: string, build: number, through: number, previous: EngineTableFile | undefined): Promise<EngineTableFile> {
  const sources = await fetchSources(sha)
  const released = await fetchSources('b' + build)
  if (released.arch !== sources.arch || released.vocab !== sources.vocab || released.ggml !== sources.ggml) throw new Error('release b' + build + ' does not hold the sources of llama.cpp ' + sha + ' · give --build the release build of that commit')
  const table = engineTableFromSources(sources, sha, previous?.image)
  const newest = through === build ? sources : await fetchSources('b' + through)
  const top = { architectures: architecturesOf(newest.arch, 'b' + through), preTokenizers: preTokenizersOf(newest.vocab, 'b' + through) }
  const carried = previous?.builds?.floor === BUILDS_FLOOR && previous.builds.through <= through ? previous.builds : undefined
  const from = carried?.through ?? BUILDS_FLOOR
  return {
    ...table, build,
    builds: { floor: BUILDS_FLOOR, through, architectures: await firstBuilds('architectures', top.architectures, from, through, carried?.architectures ?? {}), preTokenizers: await firstBuilds('preTokenizers', top.preTokenizers, from, through, carried?.preTokenizers ?? {}) },
  }
}

export function imageStampProblems(stamp: EngineImageStamp, sha: string, image: string, cudaArchitectures: string): string[] {
  const problems: string[] = []
  if (stamp.ref + '@' + stamp.digest !== image) problems.push('the image stamp names ' + stamp.ref + '@' + stamp.digest + ' but recipes.ts serves ' + image)
  if (stamp.revision !== sha) problems.push('the served image ' + stamp.digest.slice(0, 19) + ' was built at llama.cpp ' + stamp.revision + ' (registry label) while identity.ts pins ' + sha + ' · publish an image at the pinned commit and stamp it with --image')
  if (stamp.cudaArchitectures !== cudaArchitectures) problems.push('the served image was built for CUDA ' + stamp.cudaArchitectures + ' while the Dockerfile names ' + cudaArchitectures)
  return problems
}

export function engineProblems(input: { asset: EngineTableFile; sha: string; build: string; image: string; dockerfile: string; workflow: string }): string[] {
  const { asset, sha, image } = input
  const problems: string[] = []
  if (asset.llamacpp !== sha) problems.push('the table was generated at llama.cpp ' + asset.llamacpp + ' but identity.ts pins ' + sha)
  const shaPins = {
    'Dockerfile ARG LLAMA_CPP_SHA': all(input.dockerfile, /^ARG LLAMA_CPP_SHA=([0-9a-f]{40})$/gm),
    'workflow upstream_sha default': all(input.workflow, /^\s+default: ([0-9a-f]{40})$/gm),
    'workflow upstream_sha fallback': all(input.workflow, /inputs\.upstream_sha \|\| '([0-9a-f]{40})'/g),
  }
  for (const [name, values] of Object.entries(shaPins)) {
    if (!values.length) problems.push(name + ' is missing')
    for (const value of values) if (value !== sha) problems.push(name + ' pins ' + value + ' while identity.ts pins ' + sha)
  }
  if (!Array.isArray(asset.architectures) || asset.architectures.length < 50 || !Array.isArray(asset.tensors) || asset.tensors.length < 100) problems.push('the table is too small to be ' + ARCH_SOURCE)
  if (!/^[0-9a-f]{64}$/.test(asset.sourceSha256)) problems.push('the table carries no ' + ARCH_SOURCE + ' digest')
  const ids = Object.values(asset.types ?? {})
  if (ids.length < 30 || !Number.isInteger(asset.typeCount) || Math.max(...ids) >= asset.typeCount) problems.push('the table carries no tensor type set from ' + GGML_SOURCE)
  if (!/^[0-9a-f]{64}$/.test(asset.ggmlSourceSha256 ?? '')) problems.push('the table carries no ' + GGML_SOURCE + ' digest')
  if (!Array.isArray(asset.preTokenizers) || asset.preTokenizers.length < 50 || !Array.isArray(asset.bpeTokenizers) || !asset.bpeTokenizers.includes('gpt2') || !/^[0-9a-f]{64}$/.test(asset.vocabSourceSha256 ?? '')) problems.push('the table carries no pre-tokenizer set from ' + VOCAB_SOURCE)
  const builds = asset.builds
  if (!Number.isInteger(asset.build) || !builds || builds.floor > asset.build || asset.build > builds.through) problems.push('the table names no release build of llama.cpp ' + asset.llamacpp + ' within its first builds · regenerate it with --sha ' + asset.llamacpp + ' --build <its release build>')
  else {
    if (asset.llamacpp === sha && 'b' + asset.build !== input.build) problems.push('the table was generated for llama.cpp b' + asset.build + ' but identity.ts pins ' + input.build + ' · regenerate it with --sha ' + sha + ' --build ' + input.build.slice(1))
    for (const kind of ['architectures', 'preTokenizers'] as const) {
      const unplaced = (asset[kind] ?? []).filter(name => !(Number(builds[kind]?.[name]) >= builds.floor && Number(builds[kind]?.[name]) <= asset.build))
      if (unplaced.length) problems.push(unplaced.length + ' ' + (kind === 'architectures' ? 'architectures' : 'pre-tokenizers') + ' of the table have no first build from b' + builds.floor + ' to b' + asset.build + ' (e.g. ' + unplaced[0] + ') · regenerate the table')
    }
  }
  const archPins = {
    'Dockerfile ARG CUDA_ARCHITECTURES': all(input.dockerfile, /^ARG CUDA_ARCHITECTURES="([0-9;]+)"$/gm),
    'workflow arches default': all(input.workflow, /^\s+default: '([0-9;]+)'$/gm),
    'workflow arches fallback': all(input.workflow, /inputs\.arches \|\| '([0-9;]+)'/g),
  }
  const arches = new Set(Object.values(archPins).flat())
  for (const [name, values] of Object.entries(archPins)) if (!values.length) problems.push(name + ' is missing')
  if (arches.size > 1) problems.push('the CUDA architectures disagree: ' + [...arches].join(' vs '))
  if (!asset.image) problems.push('the table carries no image stamp · run bun scripts/host/export-llamacpp-engine.ts --image once the engine image is published')
  else problems.push(...imageStampProblems(asset.image, sha, image, [...arches][0] ?? ''))
  return problems
}

export async function readRegistryImage(image: string, options: { fetch?: typeof fetch; insecure?: boolean; now?: () => Date } = {}): Promise<{ ok: true; stamp: EngineImageStamp } | { ok: false; words: string }> {
  const doFetch = options.fetch ?? fetch
  const match = /^([^/@]+)\/([^@]+)@(sha256:[0-9a-f]{64})$/.exec(image)
  if (!match) return { ok: false, words: 'the image reference is not host/name@sha256:digest: ' + image }
  const host = match[1]!
  const name = match[2]!
  const digest = match[3]!
  const origin = (options.insecure ? 'http://' : 'https://') + host
  const get = (url: string, accept: string, token?: string): Promise<Response> => doFetch(url, { headers: { Accept: accept, ...(token ? { Authorization: 'Bearer ' + token } : {}) }, redirect: 'manual', signal: AbortSignal.timeout(20_000) })
  const digested = async (response: Response, want: string, what: string): Promise<string | { words: string }> => {
    if (!response.ok) return { words: host + ' answered HTTP ' + response.status + ' for ' + what }
    const text = await response.text()
    const have = 'sha256:' + sha256(text)
    return have === want ? text : { words: host + ' answered ' + what + ' whose digest is ' + have + ', not ' + want }
  }
  try {
    const tokenResponse = await get(origin + '/token?scope=repository:' + name + ':pull&service=' + host, 'application/json')
    if (!tokenResponse.ok) return { ok: false, words: host + ' answered HTTP ' + tokenResponse.status + ' for an anonymous pull token' }
    const token = (await tokenResponse.json() as { token?: string }).token
    if (!token) return { ok: false, words: host + ' issued no pull token' }
    const indexText = await digested(await get(origin + '/v2/' + name + '/manifests/' + digest, MANIFEST_ACCEPT, token), digest, image)
    if (typeof indexText !== 'string') return { ok: false, words: indexText.words }
    let manifest = JSON.parse(indexText) as Manifest
    let manifestDigest = digest
    if (Array.isArray(manifest.manifests)) {
      const amd64 = manifest.manifests.find(entry => entry.platform?.os === 'linux' && entry.platform.architecture === 'amd64')
      if (!amd64) return { ok: false, words: image + ' carries no linux/amd64 manifest' }
      manifestDigest = amd64.digest
      const manifestText = await digested(await get(origin + '/v2/' + name + '/manifests/' + manifestDigest, MANIFEST_ACCEPT, token), manifestDigest, 'the linux/amd64 manifest')
      if (typeof manifestText !== 'string') return { ok: false, words: manifestText.words }
      manifest = JSON.parse(manifestText) as Manifest
    }
    const configDigest = manifest.config?.digest
    if (!configDigest) return { ok: false, words: 'the manifest ' + manifestDigest + ' names no image config' }
    let configResponse = await get(origin + '/v2/' + name + '/blobs/' + configDigest, 'application/octet-stream', token)
    const location = configResponse.headers.get('location')
    if (configResponse.status >= 300 && configResponse.status < 400 && location) { await configResponse.body?.cancel().catch(() => {}); configResponse = await doFetch(new URL(location, origin).toString(), { signal: AbortSignal.timeout(20_000) }) }
    const configText = await digested(configResponse, configDigest, 'the image config')
    if (typeof configText !== 'string') return { ok: false, words: configText.words }
    const labels = (JSON.parse(configText) as { config?: { Labels?: Record<string, string> } }).config?.Labels ?? {}
    const revision = labels['org.opencontainers.image.revision']
    const cudaArchitectures = labels['ai.mercury.cuda.architectures']
    if (!revision || !cudaArchitectures) return { ok: false, words: 'the image config of ' + image + ' carries no org.opencontainers.image.revision and ai.mercury.cuda.architectures labels' }
    const readOn = (options.now?.() ?? new Date()).toISOString().slice(0, 10)
    return { ok: true, stamp: { ref: host + '/' + name, digest, manifest: manifestDigest, revision, cudaArchitectures, created: labels['org.opencontainers.image.created'] ?? '', readOn, evidence: 'OCI labels of the linux/amd64 config read from ' + host + ' on ' + readOn + ' · says which commit and CUDA targets the binary was built with · not a boot test' } }
  } catch (error) {
    return { ok: false, words: host + ' did not answer: ' + (error instanceof Error ? error.message : String(error)) }
  }
}

function pinsOfTree(): { dockerfile: string; workflow: string; cudaArchitectures: string } {
  const dockerfile = readFileSync(resolve(root, DOCKERFILE), 'utf8')
  return { dockerfile, workflow: readFileSync(resolve(root, WORKFLOW), 'utf8'), cudaArchitectures: /^ARG CUDA_ARCHITECTURES="([0-9;]+)"$/m.exec(dockerfile)?.[1] ?? '' }
}

function check(): void {
  const asset = readAsset()
  const problems = engineProblems({ asset, sha: LLAMACPP_ENGINE_SHA, build: LLAMACPP_RELEASE.build, image: LLAMACPP_ENGINE_IMAGE, ...pinsOfTree() })
  if (problems.length) { for (const problem of problems) console.error('llamacpp-engine: ' + problem); process.exit(1) }
  console.log('llamacpp-engine: ' + ASSET + ' is current for llama.cpp ' + asset.llamacpp + ' (b' + asset.build + ': ' + asset.architectures.length + ' architectures, ' + asset.preTokenizers.length + ' pre-tokenizers, ' + asset.tensors.length + ' tensor names, ' + Object.keys(asset.types).length + ' tensor types; first builds from b' + asset.builds.floor + ' to b' + asset.builds.through + ') · served image ' + asset.image!.digest.slice(0, 19) + ' built at that commit for CUDA ' + asset.image!.cudaArchitectures + ' (registry labels read ' + asset.image!.readOn + ')')
}

async function stampImage(): Promise<void> {
  const asset = readAsset()
  const read = await readRegistryImage(LLAMACPP_ENGINE_IMAGE)
  if (!read.ok) { console.error('llamacpp-engine: ' + read.words); process.exit(1) }
  const stamp = read.stamp
  const problems = imageStampProblems(stamp, LLAMACPP_ENGINE_SHA, LLAMACPP_ENGINE_IMAGE, pinsOfTree().cudaArchitectures)
  if (problems.length) { for (const problem of problems) console.error('llamacpp-engine: ' + problem); console.error('llamacpp-engine: nothing stamped'); process.exit(1) }
  writeAsset({ ...asset, image: stamp })
  console.log('llamacpp-engine: ' + ASSET + ' stamps ' + LLAMACPP_ENGINE_IMAGE + ' · built at llama.cpp ' + stamp.revision + ' for CUDA ' + stamp.cudaArchitectures + ' on ' + stamp.created + ' (registry labels; not a boot test)')
  if (!asset.llamacpp || asset.llamacpp !== stamp.revision) console.error('llamacpp-engine: the table was generated at ' + asset.llamacpp + '; regenerate it with --sha ' + stamp.revision)
}

async function reviewUpstream(ref: string): Promise<void> {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  const api = async <T>(path: string): Promise<T> => {
    const response = await fetch('https://api.github.com/repos/' + UPSTREAM + path, { headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } })
    if (!response.ok) throw new Error('GitHub answered HTTP ' + response.status + ' for ' + path)
    return response.json() as Promise<T>
  }
  const commit = await api<{ sha: string; commit: { committer: { date: string }; message: string } }>('/commits/' + ref)
  const compare = await api<{ ahead_by: number; behind_by: number }>('/compare/' + LLAMACPP_ENGINE_SHA + '...' + commit.sha)
  const sources = await fetchSources(commit.sha)
  const next = engineTableFromSources(sources, commit.sha)
  const current = readAsset()
  const added = (now: readonly string[], before: readonly string[]): string[] => now.filter(item => !before.includes(item))
  const typesOf = (table: { types: Record<string, number> }): string[] => Object.entries(table.types).map(([name, id]) => name + '=' + id)
  console.log('llamacpp-engine: pinned ' + LLAMACPP_ENGINE_SHA + ' · ' + ref + ' is ' + commit.sha + ' (' + commit.commit.committer.date + ' · ' + commit.commit.message.split('\n')[0] + ') · ' + compare.ahead_by + ' commits ahead, ' + compare.behind_by + ' behind')
  console.log('llamacpp-engine: architectures +' + added(next.architectures, current.architectures).length + ' −' + added(current.architectures, next.architectures).length + (added(next.architectures, current.architectures).length ? ' (' + added(next.architectures, current.architectures).join(', ') + ')' : ''))
  console.log('llamacpp-engine: pre-tokenizers +' + added(next.preTokenizers, current.preTokenizers).length + ' −' + added(current.preTokenizers, next.preTokenizers).length + (added(next.preTokenizers, current.preTokenizers).length ? ' (' + added(next.preTokenizers, current.preTokenizers).join(', ') + ')' : ''))
  console.log('llamacpp-engine: tensor names +' + added(next.tensors, current.tensors).length + ' −' + added(current.tensors, next.tensors).length + (added(next.tensors, current.tensors).length ? ' (' + added(next.tensors, current.tensors).join(', ') + ')' : ''))
  console.log('llamacpp-engine: tensor types +' + added(typesOf(next), typesOf(current)).length + ' −' + added(typesOf(current), typesOf(next)).length + (added(typesOf(next), typesOf(current)).length ? ' (' + added(typesOf(next), typesOf(current)).join(', ') + ')' : '') + ' · GGML_TYPE_COUNT ' + current.typeCount + ' → ' + next.typeCount)
  console.log('llamacpp-engine: to move the pin: bun scripts/host/export-llamacpp-engine.ts --sha ' + commit.sha + ' --build <its release build> · set LLAMACPP_RELEASE and LLAMACPP_RELEASE_ASSETS in src/models/local-engine/server/identity.ts and record that release as bun scripts/host/prove-llamacpp-release-pin.ts says, ARG LLAMA_CPP_SHA in ' + DOCKERFILE + ' and the upstream_sha default/fallback in ' + WORKFLOW + ' · publish the engine image at that commit · set LLAMACPP_ENGINE_IMAGE to its digest · bun scripts/host/export-llamacpp-engine.ts --image · --check')
}

if (import.meta.main) {
  if (process.argv.includes('--check')) check()
  else if (process.argv.includes('--image')) await stampImage()
  else if (process.argv.includes('--upstream')) await reviewUpstream(argumentAfter('--upstream') ?? 'master')
  else {
    const sha = argumentAfter('--sha') ?? LLAMACPP_ENGINE_SHA
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('--sha wants a full llama.cpp commit')
    let previous: EngineTableFile | undefined
    try { previous = readAsset() } catch { previous = undefined }
    const build = Number(argumentAfter('--build') ?? (previous?.llamacpp === sha ? previous.build : Number.NaN))
    if (!Number.isInteger(build) || build <= 1) throw new Error('--build wants the release build of llama.cpp ' + sha + ' (the number of its b-tag)')
    const through = Number(argumentAfter('--through') ?? Math.max(build, previous?.builds?.floor === BUILDS_FLOOR ? previous.builds.through : 0))
    if (!Number.isInteger(through) || through < build) throw new Error('--through wants a release build at or after b' + build)
    const table = await engineTable(sha, build, through, previous)
    writeAsset(table)
    console.log('llamacpp-engine: wrote ' + ASSET + ' for llama.cpp ' + sha + ' (b' + build + ': ' + table.architectures.length + ' architectures, ' + table.preTokenizers.length + ' pre-tokenizers, ' + table.tensors.length + ' tensor names, ' + Object.keys(table.types).length + ' tensor types; first builds from b' + BUILDS_FLOOR + ' to b' + through + ')')
    if (sha !== LLAMACPP_ENGINE_SHA) console.error('llamacpp-engine: identity.ts still pins ' + LLAMACPP_ENGINE_SHA + '; the check stays red until it names ' + sha)
    const image = table.image
    if (image && image.revision !== sha) console.error('llamacpp-engine: the served image ' + image.digest.slice(0, 19) + ' was built at ' + image.revision + '; the check stays red until an image built at ' + sha + ' is published and stamped with --image')
  }
}
