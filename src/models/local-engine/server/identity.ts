import { accessSync, constants } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { MERCURY_VERSION } from '../../../platform/product/product.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

export const ENGINE_SERVED_BY = 'mercury-llamacpp'
export const ENGINE_OWNER = 'mercury'
export const ENGINE_FLAG = '--local-engine'
export const ENGINE_BUNDLE = 'local-engine.mjs'
export const ENGINE_VERSION = MERCURY_VERSION
export const ENGINE_WORDS = "Mercury's engine"
export const ENGINE_SENTENCE = "served by Mercury's engine on this machine"
export const ENGINE_SPEAKER = 'mercury-engine'
export const ENGINE_USER_AGENT = `mercury-engine/${ENGINE_VERSION}`
export const ENGINE_CHILD_PREFIX = '[llama.cpp] '
export const LLAMACPP_RELEASE = { build: 'b12977', commit: '1579b02545274244eb159d204218d8dfab37baf0' } as const
export const LLAMACPP_RELEASE_ASSETS = {
  'darwin-arm64-metal': {
    name: 'llama-b12977-bin-macos-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-macos-arm64.tar.gz',
    bytes: 17_066_377,
    sha256: '3eca6041c3a4e1a42c56136c34b88c55f5dc52028b8947f3e688548de1d7b1c9',
  },
  'darwin-x64-cpu': {
    name: 'llama-b12977-bin-macos-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-macos-x64.tar.gz',
    bytes: 12_780_508,
    sha256: '3c8fd1a9910907f13bb47481499222bad2ad47d23772347cb1c16663ace83a0f',
  },
  'linux-x64-cuda-13.5': {
    name: 'llama-b12977-bin-ubuntu-cuda-13.5-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-ubuntu-cuda-13.5-x64.tar.gz',
    bytes: 233_670_050,
    sha256: '2681e4e0c6ce86cd6ff90130b830a8afbeeb8da66ecb31003c22fd9b3e12b043',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b12977-bin-ubuntu-cuda-13.5-x64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/cudart-llama-b12977-bin-ubuntu-cuda-13.5-x64.tar.gz',
      bytes: 444_080_262,
      sha256: '3be25df1d65371c4d7bba014ed12b8c4f2fcc557c3df2202b781503b6b876ba2',
    },
  },
  'linux-x64-cuda-12.8': {
    name: 'llama-b12977-bin-ubuntu-cuda-12.8-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-ubuntu-cuda-12.8-x64.tar.gz',
    bytes: 229_754_183,
    sha256: '894a5a682bf6dd95782b2f3225da8eb042ec99dc1d934b0d6d8ac1088a2b9ef9',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b12977-bin-ubuntu-cuda-12.8-x64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/cudart-llama-b12977-bin-ubuntu-cuda-12.8-x64.tar.gz',
      bytes: 594_373_580,
      sha256: '55bdcd57443b431f9397a7256dc9d292ceb9b001e452405be0d72662bc948964',
    },
  },
  'linux-x64-vulkan': {
    name: 'llama-b12977-bin-ubuntu-vulkan-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-ubuntu-vulkan-x64.tar.gz',
    bytes: 36_505_403,
    sha256: '0c594d3959fc30b3bec61f7a6a488552bc78d97f3793ebd9e96400a4c168381a',
    glibc: '2.34',
  },
  'linux-x64-cpu': {
    name: 'llama-b12977-bin-ubuntu-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-ubuntu-x64.tar.gz',
    bytes: 23_770_604,
    sha256: '59087e9af2e630a53bc41949c297b69a34d8c2b5aa6b60e1aa1fe11804d0a76b',
    glibc: '2.34',
  },
  'linux-arm64-cuda-13.5': {
    name: 'llama-b12977-bin-ubuntu-cuda-13.5-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-ubuntu-cuda-13.5-arm64.tar.gz',
    bytes: 228_562_021,
    sha256: 'add44c88a3ba71f6738f7d8532786d1281a93606410e6e1cd53dd219828e0ca1',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b12977-bin-ubuntu-cuda-13.5-arm64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/cudart-llama-b12977-bin-ubuntu-cuda-13.5-arm64.tar.gz',
      bytes: 559_873_948,
      sha256: '30ce779518936d77631f76c507dfe944074b3b1e3018e900c4252377e1378853',
    },
  },
  'linux-arm64-cpu': {
    name: 'llama-b12977-bin-ubuntu-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-ubuntu-arm64.tar.gz',
    bytes: 19_314_037,
    sha256: '529eec8ca95e3efda5bfe0adc5d9b14ea034dfeb43d6916028f75e74aa071b8d',
    glibc: '2.38',
  },
  'win32-x64-cuda-13.5': {
    name: 'llama-b12977-bin-win-cuda-13.5-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-13.5-x64.zip',
    bytes: 234_761_095,
    sha256: '9498ee96fc0f1864422d0d9cc82edb0d5e604e3dc1b4dc80560d356a5d623a6e',
    runtime: {
      name: 'cudart-llama-bin-win-cuda-13.5-x64.zip',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/cudart-llama-bin-win-cuda-13.5-x64.zip',
      bytes: 426_314_199,
      sha256: 'c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba',
    },
  },
  'win32-x64-cuda-12.4': {
    name: 'llama-b12977-bin-win-cuda-12.4-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip',
    bytes: 375_547_503,
    sha256: '0a95aeee1a1289fb88b982f40885d9a404a5d924d127c8f8b75e6242a24a9591',
    runtime: {
      name: 'cudart-llama-bin-win-cuda-12.4-x64.zip',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/cudart-llama-bin-win-cuda-12.4-x64.zip',
      bytes: 391_443_627,
      sha256: '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6',
    },
  },
  'win32-x64-vulkan': {
    name: 'llama-b12977-bin-win-vulkan-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-vulkan-x64.zip',
    bytes: 38_599_391,
    sha256: '7eb25d19b6279242eadcd6bca45a1ffb2660b7de7fe074014ae6e2dc739c511f',
  },
  'win32-x64-cpu': {
    name: 'llama-b12977-bin-win-cpu-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cpu-x64.zip',
    bytes: 25_598_865,
    sha256: '1c61e1b217253870cd32b1f8b066c8d9873776b30a3f26720f33468361dd78f8',
  },
  'win32-arm64-cpu': {
    name: 'llama-b12977-bin-win-cpu-arm64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cpu-arm64.zip',
    bytes: 13_533_655,
    sha256: '623c2062368a14660c16d837c6b9c71e36981f21ed0bb80e226ac631552f0782',
  },
} as const
export const LLAMACPP_RUNTIME_BIN = ['.local', 'share', 'mercury-host', 'runtime', 'llama.cpp', 'build', 'bin'] as const

export type LlamaReleaseFile = { name: string; url: string; bytes: number; sha256: string }
export type LlamaReleaseAsset = LlamaReleaseFile & { runtime?: LlamaReleaseFile; glibc?: string }
export type GraphicsDrivers = { nvidia?: { driver: string; computeCap: number }; vulkanDevice?: string }
export type LlamaGlibcShort = { needs: string; has?: string; platform: NodeJS.Platform; arch: string }
export type LlamaReleasePick = { asset: LlamaReleaseAsset; short?: undefined } | { asset?: undefined; short?: LlamaGlibcShort }

const CUDA_BUILDS: ReadonlyArray<{ driver: number; computeCap: number; names: readonly string[] }> = [
  { driver: 580, computeCap: 7.5, names: ['cuda-13.5'] },
  { driver: 525, computeCap: 5, names: ['cuda-12.8', 'cuda-12.4'] },
]

function versionOrder(a: string, b: string): number {
  const [left, right] = [a, b].map(version => version.split('.').map(Number)) as [number[], number[]]
  for (let at = 0; at < Math.max(left.length, right.length); at++) if ((left[at] ?? 0) !== (right[at] ?? 0)) return (left[at] ?? 0) - (right[at] ?? 0)
  return 0
}

export function llamaReleasePick(platform: NodeJS.Platform, arch: string, machine: { drivers?: GraphicsDrivers; glibc?: string } = {}): LlamaReleasePick {
  const card = machine.drivers?.nvidia
  const cuda = card === undefined ? [] : CUDA_BUILDS.flatMap(build => (Number(card.driver.split('.')[0]) >= build.driver && card.computeCap >= build.computeCap ? build.names : []))
  const builds = ['metal', ...cuda, ...(machine.drivers?.vulkanDevice !== undefined ? ['vulkan'] : []), 'cpu']
  const published: LlamaReleaseAsset[] = builds.map(build => `${platform}-${arch}-${build}`).filter(name => Object.hasOwn(LLAMACPP_RELEASE_ASSETS, name)).map(name => LLAMACPP_RELEASE_ASSETS[name as keyof typeof LLAMACPP_RELEASE_ASSETS])
  const asset = published.find(row => row.glibc === undefined || (machine.glibc !== undefined && versionOrder(machine.glibc, row.glibc) >= 0))
  if (asset !== undefined) return { asset }
  const needs = published.flatMap(row => (row.glibc !== undefined ? [row.glibc] : [])).sort(versionOrder)[0]
  return needs === undefined ? {} : { short: { needs, ...(machine.glibc !== undefined ? { has: machine.glibc } : {}), platform, arch } }
}

export function llamaReleaseFiles(asset: LlamaReleaseAsset): LlamaReleaseFile[] {
  return asset.runtime === undefined ? [asset] : [asset, asset.runtime]
}

export function engineChildPidFile(port: number): string {
  return join(tmpdir(), 'mercury-engine', `port-${port}.pid`)
}

export function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch (error) {
    passedOver(error)
    return false
  }
}

export const LLAMACPP_BUILD_FLOOR = 11829
const LLAMACPP_FLOOR_COMMIT = '184f6536024668e8908ab8c86033d56708e62b40'
const LLAMACPP_RELEASE_BUILDS_FROM = 1000

export function llamaBuildStated(build: number): boolean {
  return Number.isInteger(build) && build >= LLAMACPP_RELEASE_BUILDS_FROM
}

export function llamaStanding(version: { build?: string; commit?: string }): 'pin' | 'floor' | 'old' | 'not-stated' {
  const build = Number(version.build)
  if (version.commit !== undefined && LLAMACPP_RELEASE.commit.startsWith(version.commit)) return 'pin'
  if (llamaBuildStated(build)) return build >= LLAMACPP_BUILD_FLOOR ? 'floor' : 'old'
  return version.commit !== undefined && LLAMACPP_FLOOR_COMMIT.startsWith(version.commit) ? 'floor' : 'not-stated'
}

export function llamaCppWords(engine: { build?: string; commit?: string } | undefined): string {
  if (engine === undefined) return 'llama.cpp'
  const build = engine.build !== undefined && llamaBuildStated(Number(engine.build.replace(/^b/, ''))) ? `b${engine.build.replace(/^b/, '')}` : undefined
  const commit = engine.commit?.slice(0, 7)
  const said = engine.build !== undefined || engine.commit !== undefined
  return ['llama.cpp', build ?? commit, ...(said && llamaStanding(engine) === 'not-stated' ? ['(build not stated)'] : [])].filter(part => part !== undefined).join(' ')
}

export function engineVersionLine(): string {
  return `Mercury engine ${ENGINE_VERSION}`
}

export function cpuModelWords(model: string | undefined = cpus()[0]?.model): string | undefined {
  if (model === undefined) return undefined
  const words = model
    .replace(/\((?:R|TM|tm|r)\)/g, '')
    .replace(/\bCPU\b/g, '')
    .replace(/@\s*[\d.]+\s*GHz/gi, '')
    .replace(/\d+-Core Processor/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  return words === '' ? undefined : words
}
