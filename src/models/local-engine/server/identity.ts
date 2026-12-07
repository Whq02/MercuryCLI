import { accessSync, constants } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { getMercuryHome } from '../../../platform/environment/envUtils.js'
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
export const LLAMACPP_RELEASE = { build: 'b13024', commit: '2ed8d0971bdc7b488dd58d21fd6ce1a0dc2b5737' } as const
export const LLAMACPP_RELEASE_ASSETS = {
  'darwin-arm64-metal': {
    name: 'llama-b13024-bin-macos-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-macos-arm64.tar.gz',
    bytes: 17_089_101,
    sha256: '275b536fe986487c7f69520e4f1e7296069da98a462576ff74ea340c4ab42ad1',
  },
  'darwin-x64-cpu': {
    name: 'llama-b13024-bin-macos-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-macos-x64.tar.gz',
    bytes: 12_802_884,
    sha256: '3ac777f28aac1515af52f1bbd45fb5015dd76b725beedc0f047d733c5f3b0cba',
  },
  'linux-x64-cuda-13.5': {
    name: 'llama-b13024-bin-ubuntu-cuda-13.5-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-ubuntu-cuda-13.5-x64.tar.gz',
    bytes: 233_883_385,
    sha256: 'bcb6c1956abc15b694744899d4e93e710612b306618e8a6003cc7eb2df7a7524',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b13024-bin-ubuntu-cuda-13.5-x64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/cudart-llama-b13024-bin-ubuntu-cuda-13.5-x64.tar.gz',
      bytes: 444_080_255,
      sha256: '63cd9d0b854cb1567f96db2c84f343be5f97c7c72f32fa1dc18c2a9518b5b7cf',
    },
  },
  'linux-x64-cuda-12.8': {
    name: 'llama-b13024-bin-ubuntu-cuda-12.8-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-ubuntu-cuda-12.8-x64.tar.gz',
    bytes: 229_950_281,
    sha256: 'f8af3ef71741a4f5c74abcc53753a9ff5e83ed108f8a0e170bbee3a729e7d236',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b13024-bin-ubuntu-cuda-12.8-x64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/cudart-llama-b13024-bin-ubuntu-cuda-12.8-x64.tar.gz',
      bytes: 594_379_547,
      sha256: '3c9026a42f4ee1b9fd800f715481aa24f8fe4aa0d69540067bb3b7a25e9a75e2',
    },
  },
  'linux-x64-vulkan': {
    name: 'llama-b13024-bin-ubuntu-vulkan-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-ubuntu-vulkan-x64.tar.gz',
    bytes: 36_598_387,
    sha256: '3b90130dd02ba0f51e7c31248d559f1e08353ea6a7fe77bd2693f97f0579b68f',
    glibc: '2.34',
  },
  'linux-x64-cpu': {
    name: 'llama-b13024-bin-ubuntu-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-ubuntu-x64.tar.gz',
    bytes: 23_818_051,
    sha256: 'a0a13d30a81bd6ed7d801f11567c6768a4b91eed237ea513b6cebabbf3520a46',
    glibc: '2.34',
  },
  'linux-arm64-cuda-13.5': {
    name: 'llama-b13024-bin-ubuntu-cuda-13.5-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-ubuntu-cuda-13.5-arm64.tar.gz',
    bytes: 228_783_541,
    sha256: 'd2c18acb2a998511a9ecbc08642c4e21b47260241fb25f9a386da683889758e0',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b13024-bin-ubuntu-cuda-13.5-arm64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/cudart-llama-b13024-bin-ubuntu-cuda-13.5-arm64.tar.gz',
      bytes: 559_873_998,
      sha256: '1a0bda468b93c5005030b6830affee1cb93e5e6736551b63671a20231885974c',
    },
  },
  'linux-arm64-cpu': {
    name: 'llama-b13024-bin-ubuntu-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-ubuntu-arm64.tar.gz',
    bytes: 19_360_947,
    sha256: '9b3db26eadaec0cb7d8abfb03516deaffdd43c733e5981023d803f3cfa13ac73',
    glibc: '2.38',
  },
  'win32-x64-cuda-13.5': {
    name: 'llama-b13024-bin-win-cuda-13.5-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-win-cuda-13.5-x64.zip',
    bytes: 234_979_953,
    sha256: '1d39d900695579c3aab940e33292c8c78647f2ac8e5bb15389ce15f447d62fa9',
    runtime: {
      name: 'cudart-llama-bin-win-cuda-13.5-x64.zip',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/cudart-llama-bin-win-cuda-13.5-x64.zip',
      bytes: 426_314_199,
      sha256: 'c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba',
    },
  },
  'win32-x64-cuda-12.4': {
    name: 'llama-b13024-bin-win-cuda-12.4-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-win-cuda-12.4-x64.zip',
    bytes: 375_835_910,
    sha256: '47555ce07319915e0507e4773ca40620c09b728c11d9d283e83362502a97b59f',
    runtime: {
      name: 'cudart-llama-bin-win-cuda-12.4-x64.zip',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/cudart-llama-bin-win-cuda-12.4-x64.zip',
      bytes: 391_443_627,
      sha256: '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6',
    },
  },
  'win32-x64-vulkan': {
    name: 'llama-b13024-bin-win-vulkan-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-win-vulkan-x64.zip',
    bytes: 38_680_276,
    sha256: '7eca536aa65ffae82f83f9a5880ba1d72366c239e43fb3a99be3938e3adf591f',
  },
  'win32-x64-cpu': {
    name: 'llama-b13024-bin-win-cpu-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-win-cpu-x64.zip',
    bytes: 25_631_335,
    sha256: 'd081e58e8c7428774e6bb512cc0c68f35bb274c145e49186369edb1ddba7364a',
  },
  'win32-arm64-cpu': {
    name: 'llama-b13024-bin-win-cpu-arm64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13024/llama-b13024-bin-win-cpu-arm64.zip',
    bytes: 13_560_993,
    sha256: 'b4a9bcc8ccee512fbdb115d9e3ae263d7530ef7a823f2f5a1292d31de9862be9',
  },
} as const
export const LLAMACPP_RUNTIME_BIN = ['.local', 'share', 'mercury-host', 'runtime', 'llama.cpp', 'build', 'bin'] as const
export const LLAMACPP_RUNTIME_BIN_WIN32 = ['Mercury', 'host', 'runtime', 'llama.cpp', 'build', 'bin'] as const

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
  return join(getMercuryHome(), 'mercury-engine', `port-${port}.pid`)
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
