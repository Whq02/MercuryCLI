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
export const ENGINE_LOAD_WAIT_MS = 15 * 60_000
export const ENGINE_PROMPT_CACHE_GIB = 1
export const LLAMACPP_RELEASE = { build: 'b13082', commit: '5c28615b8266246ce5859320fad5ca622682e4aa' } as const
export const LLAMACPP_RELEASE_ASSETS = {
  'darwin-arm64-metal': {
    name: 'llama-b13082-bin-macos-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-macos-arm64.tar.gz',
    bytes: 17_239_432,
    sha256: '66930dcbfc00a44c4f1b36a469a9b3645c684c6e7e335e439bada11a8f4c34b4',
  },
  'darwin-x64-cpu': {
    name: 'llama-b13082-bin-macos-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-macos-x64.tar.gz',
    bytes: 12_818_149,
    sha256: '8638c5d943b888c24c234b947f37856ded4df4dc6f7bf73b78ef23f20a894293',
  },
  'linux-x64-cuda-13.5': {
    name: 'llama-b13082-bin-ubuntu-cuda-13.5-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-ubuntu-cuda-13.5-x64.tar.gz',
    bytes: 234_233_137,
    sha256: 'e0f4a70a2702d079bdcc56afea342d8ea207c477896787b4f4512eecf03c7378',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b13082-bin-ubuntu-cuda-13.5-x64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/cudart-llama-b13082-bin-ubuntu-cuda-13.5-x64.tar.gz',
      bytes: 444_080_032,
      sha256: '2fa364a6928c40ef1ed58fbeab8ffb18d0e47dc87f3cc22495f0828c776c8c44',
    },
  },
  'linux-x64-cuda-12.8': {
    name: 'llama-b13082-bin-ubuntu-cuda-12.8-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-ubuntu-cuda-12.8-x64.tar.gz',
    bytes: 230_493_541,
    sha256: '3978188a824b74a0e8006d7f9d1e4fdf3f168386e9aa6e0a583c6c9178374bcd',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b13082-bin-ubuntu-cuda-12.8-x64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/cudart-llama-b13082-bin-ubuntu-cuda-12.8-x64.tar.gz',
      bytes: 594_379_616,
      sha256: 'ecbdcfb0ccfc1b06479b3cdb3f468e5a84e0467aaf34920b8a0797b32b61c7ab',
    },
  },
  'linux-x64-vulkan': {
    name: 'llama-b13082-bin-ubuntu-vulkan-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-ubuntu-vulkan-x64.tar.gz',
    bytes: 36_648_522,
    sha256: 'a7c3d2e653434981ebb240e65e67f51817e54ec6cc97e6d274ab526e6cb3f64a',
    glibc: '2.34',
  },
  'linux-x64-cpu': {
    name: 'llama-b13082-bin-ubuntu-x64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-ubuntu-x64.tar.gz',
    bytes: 23_838_319,
    sha256: 'ac94d2827956dc3c5c9f574141c0e4fbd8450bb46fbfa32f625790b9329ff7a6',
    glibc: '2.34',
  },
  'linux-arm64-cuda-13.5': {
    name: 'llama-b13082-bin-ubuntu-cuda-13.5-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-ubuntu-cuda-13.5-arm64.tar.gz',
    bytes: 229_178_668,
    sha256: '87a5ca228c8729667b1a68b5fa1d16d9ad6f34c82dbafb0e6415babbb781a31c',
    glibc: '2.38',
    runtime: {
      name: 'cudart-llama-b13082-bin-ubuntu-cuda-13.5-arm64.tar.gz',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/cudart-llama-b13082-bin-ubuntu-cuda-13.5-arm64.tar.gz',
      bytes: 559_873_895,
      sha256: '7eb5308663b1f1798a2574e7b303b4612531c55349afe873b9609e8631241fec',
    },
  },
  'linux-arm64-cpu': {
    name: 'llama-b13082-bin-ubuntu-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-ubuntu-arm64.tar.gz',
    bytes: 19_373_398,
    sha256: 'e7383dd543c0ce31bd02ac3d825c2afa24ed546e0f540c7a781fff4bbd19ea03',
    glibc: '2.38',
  },
  'win32-x64-cuda-13.5': {
    name: 'llama-b13082-bin-win-cuda-13.5-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-win-cuda-13.5-x64.zip',
    bytes: 235_297_030,
    sha256: '166f7300e7f7e31392f61ec676c8dd61137dcaa8f63ddc84463a1be659ca19d8',
    runtime: {
      name: 'cudart-llama-bin-win-cuda-13.5-x64.zip',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/cudart-llama-bin-win-cuda-13.5-x64.zip',
      bytes: 426_314_199,
      sha256: 'c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba',
    },
  },
  'win32-x64-cuda-12.4': {
    name: 'llama-b13082-bin-win-cuda-12.4-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-win-cuda-12.4-x64.zip',
    bytes: 376_892_235,
    sha256: 'f4d53e7232198de43fa61a63d118eae1c816eb16486d34c817eb34d4109f9828',
    runtime: {
      name: 'cudart-llama-bin-win-cuda-12.4-x64.zip',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/cudart-llama-bin-win-cuda-12.4-x64.zip',
      bytes: 391_443_627,
      sha256: '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6',
    },
  },
  'win32-x64-vulkan': {
    name: 'llama-b13082-bin-win-vulkan-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-win-vulkan-x64.zip',
    bytes: 38_726_398,
    sha256: '1cbe5f4d78648d50931604aea801e191af33e1c85d98600a70eb452c5109b263',
  },
  'win32-x64-cpu': {
    name: 'llama-b13082-bin-win-cpu-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-win-cpu-x64.zip',
    bytes: 25_643_930,
    sha256: '849d59ba0f87d1a7411aad0ecc8607d84f94a8f4a64bfc62c9c43cefe222c391',
  },
  'win32-arm64-cpu': {
    name: 'llama-b13082-bin-win-cpu-arm64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13082/llama-b13082-bin-win-cpu-arm64.zip',
    bytes: 13_572_844,
    sha256: 'a4f960b7d00c7af00134ba3cdcd64b49aecb12157acbf82742225c66866c1dd1',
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

export function llamaSeparatesToolTemplate(props: Record<string, unknown> | undefined): boolean {
  const template = props?.chat_template
  const caps = props?.chat_template_caps as Record<string, unknown> | undefined
  const build = typeof props?.build_info === 'string' ? /^b(\d+)-/.exec(props.build_info)?.[1] : undefined
  return build !== undefined && Number(build) >= 12977 && caps?.supports_tools === true && caps.supports_tool_calls === true &&
    typeof template === 'string' && template.includes('<|im_start|>system') && /\btool\s*\|\s*tojson\b/.test(template) &&
    template.includes('<tool_call>') && template.includes('<args-json-object>') && template.includes('<tool_response>')
}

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
