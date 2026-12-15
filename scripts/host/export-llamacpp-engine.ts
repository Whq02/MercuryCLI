import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { LLAMACPP_ENGINE_IMAGE, LLAMACPP_ENGINE_SHA } from '../../src/models/hosting/recipes.ts'
import { LLAMACPP_RELEASE } from '../../src/models/local-engine/server/identity.ts'

const root = resolve(import.meta.dirname, '../..')
const ASSET = 'assets/host/llamacpp-engine.json'
const UPSTREAM = 'ggml-org/llama.cpp'
const ARCH_SOURCE = 'src/llama-arch.cpp'
const GGML_SOURCE = 'ggml/include/ggml.h'
const VOCAB_SOURCE = 'src/llama-vocab.cpp'
const BUILDS_FLOOR = 11829
const MANIFEST_ACCEPT = 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'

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
const writeAsset = (table: EngineTableFile): void => { writeFileSync(resolve(root, ASSET), JSON.stringify(canonical(table), null, 2) + '\n') }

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

export async function readRegistryImage(image: string): Promise<{ ok: true; stamp: EngineImageStamp } | { ok: false; words: string }> {
  const match = /^([^/@]+)\/([^@]+)@(sha256:[0-9a-f]{64})$/.exec(image)
  if (!match) return { ok: false, words: 'the image reference is not host/name@sha256:digest: ' + image }
  const host = match[1]!
  const name = match[2]!
  const digest = match[3]!
  const origin = 'https://' + host
  const get = (url: string, accept: string, token?: string): Promise<Response> => fetch(url, { headers: { Accept: accept, ...(token ? { Authorization: 'Bearer ' + token } : {}) }, redirect: 'manual', signal: AbortSignal.timeout(20_000) })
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
    if (configResponse.status >= 300 && configResponse.status < 400 && location) { await configResponse.body?.cancel().catch(() => {}); configResponse = await fetch(new URL(location, origin).toString(), { signal: AbortSignal.timeout(20_000) }) }
    const configText = await digested(configResponse, configDigest, 'the image config')
    if (typeof configText !== 'string') return { ok: false, words: configText.words }
    const labels = (JSON.parse(configText) as { config?: { Labels?: Record<string, string> } }).config?.Labels ?? {}
    const revision = labels['org.opencontainers.image.revision']
    const cudaArchitectures = labels['ai.mercury.cuda.architectures']
    if (!revision || !cudaArchitectures) return { ok: false, words: 'the image config of ' + image + ' carries no org.opencontainers.image.revision and ai.mercury.cuda.architectures labels' }
    const readOn = new Date().toISOString().slice(0, 10)
    return { ok: true, stamp: { ref: host + '/' + name, digest, manifest: manifestDigest, revision, cudaArchitectures, created: labels['org.opencontainers.image.created'] ?? '', readOn, evidence: 'OCI labels of the linux/amd64 config read from ' + host + ' on ' + readOn + ' · says which commit and CUDA targets the binary was built with · not a boot test' } }
  } catch (error) {
    return { ok: false, words: host + ' did not answer: ' + (error instanceof Error ? error.message : String(error)) }
  }
}

async function stampImage(): Promise<void> {
  const asset = readAsset()
  const read = await readRegistryImage(LLAMACPP_ENGINE_IMAGE)
  if (!read.ok) { console.error('llamacpp-engine: ' + read.words); process.exit(1) }
  const stamp = read.stamp
  writeAsset({ ...asset, image: stamp })
  console.log('llamacpp-engine: ' + ASSET + ' stamps ' + LLAMACPP_ENGINE_IMAGE + ' · built at llama.cpp ' + stamp.revision + ' for CUDA ' + stamp.cudaArchitectures + ' on ' + stamp.created + ' (registry labels; not a boot test)')
}

if (import.meta.main) {
  if (process.argv.includes('--image')) await stampImage()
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
  }
}
