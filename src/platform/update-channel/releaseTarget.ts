
export const RELEASE_TARGETS = ['linux-x64', 'linux-arm64', 'macos-arm64', 'macos-x64', 'windows-x64', 'windows-arm64'] as const
export type ReleaseTarget = (typeof RELEASE_TARGETS)[number]

interface BuildPlatform {
  platform: string
  arch: string
}

const PLATFORM_OF: Record<ReleaseTarget, BuildPlatform> = {
  'linux-x64': { platform: 'linux', arch: 'x64' },
  'linux-arm64': { platform: 'linux', arch: 'arm64' },
  'macos-arm64': { platform: 'darwin', arch: 'arm64' },
  'macos-x64': { platform: 'darwin', arch: 'x64' },
  'windows-x64': { platform: 'win32', arch: 'x64' },
  'windows-arm64': { platform: 'win32', arch: 'arm64' },
}

export function isReleaseTarget(value: string): value is ReleaseTarget {
  return RELEASE_TARGETS.some(target => target === value)
}

export function releaseTargetFor(platform: string, arch: string): ReleaseTarget | null {
  for (const target of RELEASE_TARGETS) {
    const p = PLATFORM_OF[target]
    if (p.platform === platform && p.arch === arch) return target
  }
  return null
}

export function buildPlatformOf(target: ReleaseTarget): BuildPlatform {
  return { ...PLATFORM_OF[target] }
}

export function archiveNameFor(version: string, target: ReleaseTarget): string {
  return `${archiveBaseNameFor(version, target)}.${target.startsWith('windows-') ? 'zip' : 'tar.gz'}`
}

export function archiveBaseNameFor(version: string, target: ReleaseTarget): string {
  return `mercury-v${version}-${target}`
}

export function platformKey(platform: string, arch: string): string {
  return `${platform}-${arch}`
}

export const PLATFORM_PACKAGES_PATH = 'vendor/platform-packages'

export function ripgrepPackageFor(platform: string, arch: string): string {
  return `@vscode/ripgrep-${platform}-${arch}`
}
