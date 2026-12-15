
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep, win32 as pathWin32 } from 'node:path'
import { stripExtendedLengthPrefix } from '../files/windowsPaths.js'
import { resolveLayoutRoots } from './installLayout.js'
import { nixInstallRoot } from './nixInstallRoot.js'
import { realpathSafe } from './provenanceNotice.js'
import { hostEnv } from '../environment/hostEnv.js'
import { stripExtendedLengthPrefixForPlatform } from '../host-os/paths.js'

export { nixInstallRoot } from './nixInstallRoot.js'

export type InstallProvenanceKind =
  | 'managed'
  | 'homebrew'
  | 'nix'
  | 'npm'
  | 'extracted-release'
  | 'development'
  | 'unknown'

export const HOMEBREW_UPGRADE_COMMAND = 'brew upgrade Whq02/mercury/mercury'
const NPM_UPDATE_COMMAND = 'npm update -g mercury-tech-cli'
export const NIX_UPDATE_WORDS = 'update the flake input or the profile that provides it'
export const NPM_WRAPPER_ROAD_WORDS = "installed through npm's wrapper, updated through Mercury's own channel"
const DEPLOYED_SOURCE_EVIDENCE = 'runtime-manifest.json beside the entry — a deployed source build'
export interface InstallProvenanceV1 {
  v: 1
  kind: InstallProvenanceKind
  version: string
  buildSha?: string
  activeRoot: string
  invokedPath: string
  updateOwner: 'private-channel' | 'homebrew' | 'nix' | 'npm' | 'source-build' | 'release-archive' | 'none-known'
  evidence: string[]
  disagreements: string[]
  managedCoResident?: { root: string; current: string | null }
}

interface InstallProbeFacts {
  invokedPath: string
  isWindows: boolean
  entryVersionDir: string | null
  entryVersion: string | null
  currentPointer: string | null
  currentPointerState: 'ok' | 'missing' | 'unreadable'
  pointerTargetExists: boolean
  homebrewKeg: string | null
  nixRoot?: string | null
  npmPackageDir: string | null
  entryManifestPresent: boolean
  entryRuntimeManifestPresent: boolean
  entryLaunchersPresent: boolean
  devMarkersPresent: boolean
  devCheckoutRoot?: string | null
  managedCoResident: { root: string; current: string | null } | null
  version: string
  buildSha?: string
}

function classifyInstallProvenance(f: InstallProbeFacts): InstallProvenanceV1 {
  const dirOf = f.isWindows ? pathWin32.dirname : dirname
  const base = {
    v: 1 as const,
    version: f.version,
    ...(f.buildSha ? { buildSha: f.buildSha } : {}),
    invokedPath: f.invokedPath,
  }

  if (f.nixRoot) {
    return {
      ...base,
      kind: 'nix',
      activeRoot: dirOf(f.invokedPath),
      updateOwner: 'nix',
      evidence: [`${join(f.nixRoot, 'nix-support', 'mercury')} binds this payload — Nix owns this install`],
      disagreements: [],
      ...(f.managedCoResident ? { managedCoResident: f.managedCoResident } : {}),
    }
  }

  if (f.entryVersionDir !== null) {
    if (!f.entryManifestPresent) {
      return {
        ...base,
        kind: 'unknown',
        activeRoot: f.entryVersionDir,
        updateOwner: 'none-known',
        evidence: [
          `entry runs inside a versions layout (${f.entryVersionDir})`,
          'payload manifest.json is MISSING beside the bundle — conflicting evidence',
        ],
        disagreements: ['versions layout without its payload manifest'],
      }
    }
    const disagreements: string[] = []
    if (f.currentPointerState === 'missing') {
      disagreements.push('no current.txt pointer beside the versions layout')
    } else if (f.currentPointerState === 'unreadable') {
      disagreements.push('current.txt is unreadable')
    } else if (f.currentPointer !== null && f.currentPointer !== f.entryVersion) {
      disagreements.push(
        `direct versioned invocation: running ${f.entryVersion ?? '?'} while current.txt names ${f.currentPointer}`,
      )
    }
    if (f.currentPointerState === 'ok' && !f.pointerTargetExists) {
      disagreements.push(`stale pointer: current.txt names ${f.currentPointer} but its version dir is missing`)
    }
    return {
      ...base,
      kind: 'managed',
      activeRoot: f.entryVersionDir,
      updateOwner: 'private-channel',
      evidence: [
        `entry bound to the versions layout at ${f.entryVersionDir} (IP-18: the running path, not pointer presence)`,
        'payload manifest present beside the bundle',
        ...(f.currentPointerState === 'ok' && f.currentPointer === f.entryVersion
          ? [`current.txt confirms ${f.currentPointer}`]
          : []),
      ],
      disagreements,
    }
  }

  if (f.homebrewKeg !== null) {
    return {
      ...base,
      kind: 'homebrew',
      activeRoot: dirOf(f.invokedPath),
      updateOwner: 'homebrew',
      evidence: [`entry runs inside the Homebrew keg ${f.homebrewKeg} — Homebrew owns this install`],
      disagreements: [],
      ...(f.managedCoResident ? { managedCoResident: f.managedCoResident } : {}),
    }
  }
  if (f.npmPackageDir !== null) {
    return {
      ...base,
      kind: 'npm',
      activeRoot: dirOf(f.invokedPath),
      updateOwner: 'npm',
      evidence: [`entry runs inside the npm package ${f.npmPackageDir} — npm owns this install`],
      disagreements: [],
      ...(f.managedCoResident ? { managedCoResident: f.managedCoResident } : {}),
    }
  }

  if (f.devMarkersPresent || f.entryRuntimeManifestPresent) {
    return {
      ...base,
      kind: 'development',
      activeRoot: f.devCheckoutRoot ?? dirOf(f.invokedPath),
      updateOwner: 'source-build',
      evidence: [f.devMarkersPresent ? 'build.ts + src/ + .git above the entry — a confirmed source checkout (IP-04)' : DEPLOYED_SOURCE_EVIDENCE],
      disagreements: [],
    }
  }

  if (f.entryManifestPresent && f.entryLaunchersPresent) {
    return {
      ...base,
      kind: 'extracted-release',
      activeRoot: dirOf(f.invokedPath),
      updateOwner: 'release-archive',
      evidence: ['complete release payload run in place (bundle + manifest + launchers, IP-03)'],
      disagreements: [],
      ...(f.managedCoResident ? { managedCoResident: f.managedCoResident } : {}),
    }
  }

  return {
    ...base,
    kind: 'unknown',
    activeRoot: f.invokedPath ? dirOf(f.invokedPath) : '',
    updateOwner: 'none-known',
    evidence: [
      f.invokedPath
        ? 'no managed layout, no dev markers, no complete release payload beside the entry'
        : 'no entry path to classify',
    ],
    disagreements: [],
    ...(f.managedCoResident ? { managedCoResident: f.managedCoResident } : {}),
  }
}

const winDriveOrUnc = (p: string): boolean => /^[A-Za-z]:[/\\]|^\\\\/.test(p)

function containedIn(root: string, p: string, isWindows: boolean): boolean {
  const win = isWindows && (winDriveOrUnc(root) || winDriveOrUnc(p))
  const norm = (x: string): string => {
    const r = (win ? pathWin32.resolve : resolve)(x)
    return isWindows ? r.toLowerCase() : r
  }
  const r = norm(root)
  const t = norm(p)
  const s = win ? '\\' : sep
  return t === r || t.startsWith(r.endsWith(s) ? r : r + s)
}

const pathSegments = (p: string, isWindows = false): string[] =>
  (isWindows && winDriveOrUnc(p) ? pathWin32.resolve(p) : resolve(p)).split(/[/\\]/)

function homebrewKegOf(invokedPath: string, env: NodeJS.ProcessEnv = hostEnv(), isWindows = false): string | null {
  if (!invokedPath) return null
  const clean = isWindows ? stripExtendedLengthPrefix(invokedPath) : invokedPath
  const parts = pathSegments(clean, isWindows)
  const s = isWindows && winDriveOrUnc(clean) ? '\\' : sep
  for (let i = 0; i + 3 < parts.length; i++) {
    if (parts[i] === 'Cellar' && parts[i + 1] === 'mercury' && parts[i + 2]) return parts.slice(0, i + 3).join(s)
  }
  const cellars = [env.HOMEBREW_CELLAR, env.HOMEBREW_PREFIX ? join(env.HOMEBREW_PREFIX, 'Cellar') : undefined]
  for (const cellar of cellars) {
    if (!cellar) continue
    const cleanCellar = isWindows ? stripExtendedLengthPrefix(cellar) : cellar
    const win = isWindows && (winDriveOrUnc(cleanCellar) || winDriveOrUnc(clean))
    const jn = win ? pathWin32.join : join
    const res = win ? pathWin32.resolve : resolve
    const formulaRoot = jn(cleanCellar, 'mercury')
    if (!containedIn(formulaRoot, clean, isWindows)) continue
    const below = res(clean).slice(res(formulaRoot).length).split(/[/\\]/).filter(Boolean)
    if (below.length >= 2 && below[0]) return jn(formulaRoot, below[0])
  }
  return null
}

function npmPackageDirOf(invokedPath: string, isWindows = false): string | null {
  if (!invokedPath) return null
  const clean = isWindows ? stripExtendedLengthPrefix(invokedPath) : invokedPath
  const parts = pathSegments(clean, isWindows)
  const s = isWindows && winDriveOrUnc(clean) ? '\\' : sep
  for (let i = parts.length - 2; i >= 1; i--) {
    if (parts[i - 1] === 'node_modules' && parts[i] === 'mercury-tech-cli') return parts.slice(0, i + 1).join(s)
  }
  return null
}

function readPointer(path: string): { value: string | null; state: 'ok' | 'missing' | 'unreadable' } {
  try {
    if (!existsSync(path)) return { value: null, state: 'missing' }
    const raw = readFileSync(path, 'utf8').trim()
    return raw ? { value: raw, state: 'ok' } : { value: null, state: 'unreadable' }
  } catch {
    return { value: null, state: 'unreadable' }
  }
}

function gatherInstallProbeFacts(overrides?: {
  invokedPath?: string
  platform?: NodeJS.Platform
  versionsDir?: string
  env?: NodeJS.ProcessEnv
}): InstallProbeFacts {
  const platform = overrides?.platform ?? process.platform
  const isWindows = platform === 'win32'
  const strip = (p: string): string => (isWindows ? stripExtendedLengthPrefix(p) : p)
  const dirOf = isWindows ? pathWin32.dirname : dirname
  const env = overrides?.env ?? hostEnv()
  const rawInvoked = strip(overrides?.invokedPath ?? process.argv[1] ?? '')
  const invokedPath = rawInvoked ? strip(realpathSafe(rawInvoked)) : ''
  const entryDir = invokedPath ? dirOf(invokedPath) : ''
  const homebrewKeg = invokedPath ? homebrewKegOf(invokedPath, env, isWindows) : null
  const npmPackageDir = invokedPath ? npmPackageDirOf(invokedPath, isWindows) : null

  const version =
    typeof MACRO !== 'undefined' && typeof MACRO.VERSION === 'string' ? MACRO.VERSION : 'dev'
  const buildSha =
    typeof MACRO !== 'undefined' && typeof (MACRO as { BUILD_SHA?: string }).BUILD_SHA === 'string'
      ? (MACRO as { BUILD_SHA?: string }).BUILD_SHA
      : undefined

  const rawVersionsDir = strip(overrides?.versionsDir ?? resolveLayoutRoots(platform).versionsDir)
  const versionsDir = strip(realpathSafe(rawVersionsDir))

  let entryVersionDir: string | null = null
  let entryVersion: string | null = null
  if (invokedPath && containedIn(versionsDir, invokedPath, isWindows)) {
    const win = isWindows && (winDriveOrUnc(versionsDir) || winDriveOrUnc(invokedPath))
    const res = win ? pathWin32.resolve : resolve
    const jn = win ? pathWin32.join : join
    const rel = res(invokedPath).slice(res(versionsDir).length).replace(/^[/\\]+/, '')
    const seg = rel.split(/[/\\]/)[0]
    if (seg && seg !== 'current.txt' && seg !== 'previous.txt') {
      entryVersion = seg
      entryVersionDir = jn(versionsDir, seg)
    }
  }

  const pointer = readPointer(join(versionsDir, 'current.txt'))
  const pointerTargetExists =
    pointer.state === 'ok' && pointer.value !== null
      ? existsSync(join(versionsDir, pointer.value))
      : false

  const entryManifestPresent = entryDir ? existsSync(join(entryDir, 'manifest.json')) : false
  const entryRuntimeManifestPresent = entryDir ? existsSync(join(entryDir, 'runtime-manifest.json')) : false
  const entryLaunchersPresent = entryDir
    ? ['mercury', 'mercury.exe', 'mercury.cmd', 'mercury-launch.ps1', 'mercury.ps1', 'mercury.sh'].some(l => existsSync(join(entryDir, l)))
    : false

  let devMarkersPresent = false
  let devCheckoutRoot: string | null = null
  if (entryDir) {
    for (const root of [dirOf(entryDir), dirOf(dirOf(entryDir))]) {
      if (
        existsSync(join(root, 'build.ts')) &&
        existsSync(join(root, 'src')) &&
        existsSync(join(root, '.git'))
      ) {
        devMarkersPresent = true
        devCheckoutRoot = root
        break
      }
    }
  }

  let managedCoResident: { root: string; current: string | null } | null = null
  if (entryVersionDir === null) {
    const co = readPointer(join(versionsDir, 'current.txt'))
    if (co.state === 'ok' && co.value && existsSync(join(versionsDir, co.value))) {
      managedCoResident = { root: versionsDir, current: co.value }
    }
  }

  return {
    invokedPath,
    isWindows,
    entryVersionDir,
    entryVersion,
    currentPointer: pointer.value,
    currentPointerState: pointer.state,
    pointerTargetExists,
    homebrewKeg,
    nixRoot: nixInstallRoot(invokedPath, isWindows),
    npmPackageDir,
    entryManifestPresent,
    entryRuntimeManifestPresent,
    entryLaunchersPresent,
    devMarkersPresent,
    devCheckoutRoot,
    managedCoResident,
    version,
    ...(buildSha ? { buildSha } : {}),
  }
}

let memoized: InstallProvenanceV1 | null = null

export function resolveInstallProvenance(): InstallProvenanceV1 {
  if (memoized) return memoized
  try {
    memoized = classifyInstallProvenance(gatherInstallProbeFacts())
  } catch {
    memoized = {
      v: 1,
      kind: 'unknown',
      version: typeof MACRO !== 'undefined' && typeof MACRO.VERSION === 'string' ? MACRO.VERSION : 'dev',
      activeRoot: '',
      invokedPath: stripExtendedLengthPrefixForPlatform(process.argv[1] ?? ''),
      updateOwner: 'none-known',
      evidence: ['provenance probe threw — no evidence either way'],
      disagreements: [],
    }
  }
  return memoized
}

export function isSourceCheckout(p: Pick<InstallProvenanceV1, 'kind' | 'evidence'>): boolean {
  return p.kind === 'development' && !p.evidence.includes(DEPLOYED_SOURCE_EVIDENCE)
}

export function provenanceGuidance(p: InstallProvenanceV1): string {
  switch (p.kind) {
    case 'managed':
      return 'update with `mercury update` (check: `mercury update --check`; rollback: `mercury update --rollback`)'
    case 'homebrew':
      return `update with \`mercury update\` (it runs \`${HOMEBREW_UPGRADE_COMMAND}\` after asking; \`--yes\` skips the question; check: \`mercury update --check\`)`
    case 'nix':
      return NIX_UPDATE_WORDS
    case 'npm':
      return `update with \`mercury update\` (it runs \`${NPM_UPDATE_COMMAND}\` after asking; \`--yes\` skips the question; check: \`mercury update --check\`)`
    case 'development':
      return isSourceCheckout(p) ? 'rebuild with `git pull && bun run build.ts`' : 'redeploy with scripts/ops/deploy-runtime.sh'
    case 'extracted-release':
      return 'update by extracting a newer release archive in place, or adopt the managed layout with `mercury install`'
    case 'unknown':
      return 'installation shape unrecognized — adopt the managed layout with `mercury install` for update support'
  }
}

export type ForeignInstaller =
  | { name: 'Homebrew' | 'npm'; updateCommand: string }
  | { name: 'Nix'; updateCommand: null }

export function isNpmWrapperCommand(commandPath: string, isWindows = process.platform === 'win32'): boolean {
  const strip = (p: string): string => (isWindows ? stripExtendedLengthPrefix(p) : p)
  return npmPackageDirOf(strip(realpathSafe(strip(commandPath))), isWindows) !== null
}

export function npmPackageJsonOf(p: Pick<InstallProvenanceV1, 'kind' | 'invokedPath'>): string | null {
  const isWindows = process.platform === 'win32'
  if (p.kind !== 'npm') return null
  const dir = npmPackageDirOf(p.invokedPath, isWindows)
  return dir === null ? null : (isWindows ? pathWin32.join : join)(dir, 'package.json')
}

export function foreignInstallerOf(p: Pick<InstallProvenanceV1, 'kind'>): ForeignInstaller | null {
  switch (p.kind) {
    case 'homebrew':
      return { name: 'Homebrew', updateCommand: HOMEBREW_UPGRADE_COMMAND }
    case 'nix':
      return { name: 'Nix', updateCommand: null }
    case 'npm':
      return { name: 'npm', updateCommand: NPM_UPDATE_COMMAND }
    default:
      return null
  }
}

export function provenanceLine(p: InstallProvenanceV1): string {
  const coRootName = p.managedCoResident
    ? (/\\/.test(p.managedCoResident.root) ? pathWin32.basename : basename)(p.managedCoResident.root)
    : ''
  const co = p.managedCoResident
    ? ` · co-resident managed install: ${p.managedCoResident.current} at ${coRootName}`
    : ''
  const dis = p.disagreements.length > 0 ? ` · ${p.disagreements.join(' · ')}` : ''
  return `${p.kind} ${p.version}${p.buildSha ? ` (${p.buildSha.slice(0, 9)})` : ''} at ${p.activeRoot}${co}${dis}`
}
