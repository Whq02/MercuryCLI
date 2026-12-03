import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
export const NATIVE_WORKSPACE = join(ROOT, 'native')
export const NATIVE_WORKSPACE_MANIFEST = join(NATIVE_WORKSPACE, 'Cargo.toml')
export const NATIVE_FACADE_CRATE = 'mercury_native'

type Run = { status: number | null; stdout: string; stderr: string; error?: Error }

export function runInNativeWorkspace(cmd: string, args: string[], opts: { capture?: boolean; env?: Record<string, string> } = {}): Run {
  const res = spawnSync(cmd, args, {
    cwd: NATIVE_WORKSPACE,
    env: { ...process.env, CARGO_TERM_COLOR: 'never', ...(opts.env ?? {}) },
    encoding: 'utf8',
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'inherit'],
    maxBuffer: 256 * 1024 * 1024,
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', ...(res.error ? { error: res.error } : {}) }
}

export function nativeToolVersion(cmd: string): string | null {
  const res = runInNativeWorkspace(cmd, ['--version'], { capture: true })
  if (res.error || res.status !== 0) return null
  return res.stdout.trim().split('\n')[0] ?? ''
}

export function nativeFacadeArtifact(platform: string = process.platform): string {
  if (platform === 'win32') return `${NATIVE_FACADE_CRATE}.dll`
  if (platform === 'darwin') return `lib${NATIVE_FACADE_CRATE}.dylib`
  return `lib${NATIVE_FACADE_CRATE}.so`
}

export interface NativeFacadeRequest {
  features: readonly string[]
  platform?: string
  triple?: string | null
  env?: Record<string, string>
  typedefDir?: string
  verbose?: boolean
  capture?: boolean
}

export type NativeFacadeBuild = { ok: true; file: string; ids: Set<string>; seconds: number } | { ok: false; why: string; stderr: string }

export function nativeFacadeArgs(request: NativeFacadeRequest): string[] {
  return [
    'build',
    '--release',
    '--locked',
    '-p',
    NATIVE_FACADE_CRATE,
    '--no-default-features',
    '--features',
    request.features.join(','),
    '--message-format=json-render-diagnostics',
    ...(request.verbose ? ['-vv'] : []),
    '--manifest-path',
    NATIVE_WORKSPACE_MANIFEST,
    ...(request.triple ? ['--target', request.triple] : []),
  ]
}

export function buildNativeFacade(request: NativeFacadeRequest): NativeFacadeBuild {
  const artifact = nativeFacadeArtifact(request.platform)
  const started = performance.now()
  const build = runInNativeWorkspace('cargo', nativeFacadeArgs(request), {
    capture: request.capture ?? false,
    env: { ...(request.env ?? {}), ...(request.typedefDir === undefined ? {} : { NAPI_TYPE_DEF_TMP_FOLDER: request.typedefDir }) },
  })
  const seconds = (performance.now() - started) / 1000
  if (build.error) return { ok: false, why: `cargo could not be started: ${build.error.message}`, stderr: build.stderr }
  if (build.status !== 0) return { ok: false, why: `cargo build failed (exit ${String(build.status)})`, stderr: build.stderr }
  const ids = new Set<string>()
  let file: string | null = null
  for (const line of build.stdout.split('\n')) {
    if (!line.startsWith('{"reason":"compiler-artifact"')) continue
    const message = JSON.parse(line) as { package_id?: string; target?: { name: string; kind: string[] }; filenames?: string[] }
    if (message.package_id === undefined) continue
    ids.add(message.package_id)
    if (message.target?.name === NATIVE_FACADE_CRATE && message.target.kind.includes('cdylib')) {
      file = message.filenames?.find(name => name.endsWith(artifact)) ?? file
    }
  }
  if (file === null || !existsSync(file)) return { ok: false, why: `cargo reported success but named no ${artifact}`, stderr: build.stderr }
  return { ok: true, file, ids, seconds }
}
