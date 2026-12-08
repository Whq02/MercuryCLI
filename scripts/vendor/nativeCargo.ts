import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
const NATIVE_WORKSPACE = join(ROOT, 'native')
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

function nativeFacadeArtifact(platform: string = process.platform): string {
  if (platform === 'win32') return `${NATIVE_FACADE_CRATE}.dll`
  if (platform === 'darwin') return `lib${NATIVE_FACADE_CRATE}.dylib`
  return `lib${NATIVE_FACADE_CRATE}.so`
}

function kernelFloorEnv(arch: string): Record<string, string> {
  const base: Record<string, string> = { GGML_NATIVE: 'OFF', GGML_OPENMP: 'OFF' }
  if (arch === 'x64') {
    return { ...base, GGML_AVX: 'ON', GGML_AVX2: 'ON', GGML_FMA: 'ON', GGML_F16C: 'ON', GGML_AVX512: 'OFF', GGML_AVX_VNNI: 'OFF', GGML_AMX_TILE: 'OFF' }
  }
  return base
}

const MSVC_RELEASE_FLAGS = '/MD /O2 /Ob2 /DNDEBUG /Brepro'

function toolchainEnv(platform: string, arch: string): Record<string, string> {
  if (platform === 'win32' && arch === 'x64') return { CMAKE_C_FLAGS_RELEASE: MSVC_RELEASE_FLAGS, CMAKE_CXX_FLAGS_RELEASE: `${MSVC_RELEASE_FLAGS} /utf-8` }
  if (platform !== 'win32' || arch !== 'arm64') return {}
  return {
    CMAKE_GENERATOR: 'Ninja',
    CC: 'clang-cl', CXX: 'clang-cl',
    CMAKE_C_COMPILER: 'clang-cl', CMAKE_CXX_COMPILER: 'clang-cl',
    CMAKE_C_COMPILER_TARGET: 'aarch64-pc-windows-msvc',
    CMAKE_CXX_COMPILER_TARGET: 'aarch64-pc-windows-msvc',
    CXXFLAGS: [process.env.CXXFLAGS, '/EHsc'].filter(Boolean).join(' '),
  }
}

export function libclangFound(): string | null {
  const named = process.env.LIBCLANG_PATH
  if (named !== undefined && named !== '' && existsSync(named)) return named
  const candidates: string[] = []
  if (process.platform === 'darwin') {
    candidates.push('/Library/Developer/CommandLineTools/usr/lib/libclang.dylib', '/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/lib/libclang.dylib', '/opt/homebrew/opt/llvm/lib/libclang.dylib', '/usr/local/opt/llvm/lib/libclang.dylib')
  } else if (process.platform === 'win32') {
    candidates.push('C:\\Program Files\\LLVM\\bin\\libclang.dll')
  } else {
    for (const dir of ['/usr/lib', '/usr/lib64', '/usr/lib/x86_64-linux-gnu', '/usr/lib/aarch64-linux-gnu', '/usr/local/lib']) {
      try {
        for (const name of readdirSync(dir)) if (/^libclang(-\d+(\.\d+)*)?\.so(\.\d+)*$/.test(name)) candidates.push(join(dir, name))
      } catch {
      }
    }
    try {
      for (const name of readdirSync('/usr/lib')) {
        if (/^llvm-\d+$/.test(name)) {
          try {
            for (const lib of readdirSync(join('/usr/lib', name, 'lib'))) if (/^libclang.*\.so/.test(lib)) candidates.push(join('/usr/lib', name, 'lib', lib))
          } catch {
          }
        }
      }
    } catch {
    }
  }
  const found = candidates.find(c => existsSync(c))
  return found === undefined ? null : dirname(found)
}

interface NativeBuildFacts {
  packs: readonly string[]
  command: string
  target: string
  system: string
  host: string
  cross: boolean
  triple: string | null
  cargo: boolean
  cmake: boolean
  libclang: boolean
  targetInstalled: boolean
}

export function nativeHindrance(facts: NativeBuildFacts): { why: string; remedy: string } | null {
  const transcriber = facts.packs.includes('whisper')
  if (!facts.cargo) return { why: 'no cargo on PATH', remedy: `; install a Rust toolchain (https://rustup.rs)${transcriber ? ' and cmake,' : ''} and re-run ${facts.command}${facts.packs.includes('voice') ? ', or put sox/ffmpeg on PATH for the recorder fallback' : ''}.` }
  if (facts.cross && facts.triple === null) return { why: `no cargo target triple is known for ${facts.target}`, remedy: '.' }
  if (facts.cross && !facts.targetInstalled) return { why: `the rustup target ${facts.triple} is not installed on this machine`, remedy: `; install it (rustup target add ${facts.triple}) and re-run ${facts.command}.` }
  if (transcriber && !facts.cmake) {
    const install = facts.host === 'darwin' ? 'brew install cmake' : facts.host === 'win32' ? 'winget install Kitware.CMake' : 'apt-get install cmake (or your package manager)'
    return { why: 'no cmake on PATH (whisper.cpp compiles through it)', remedy: `; install cmake (${install}) and re-run ${facts.command}.` }
  }
  if (transcriber && facts.system === 'win32' && !facts.libclang) return { why: 'no libclang found (the bindings whisper-rs ships are generated for Linux and do not compile for Windows)', remedy: `; install LLVM (winget install LLVM.LLVM) or set LIBCLANG_PATH to its bin folder, and re-run ${facts.command}.` }
  return null
}

export function transcriberPlanEnv(platform: string, arch: string): Record<string, string> {
  return { ...kernelFloorEnv(arch), ...toolchainEnv(platform, arch) }
}

export function sourcePathMaps(platform: string, targetDirectory: string): string[] {
  if (platform === 'win32') return []
  return [[ROOT, '.'], [targetDirectory, 'target']].filter(([from]) => !/\s/.test(from!)).map(([from, to]) => `-ffile-prefix-map=${from}=${to}`)
}

export function transcriberBuildEnv(platform: string, arch: string, maps: readonly string[]): Record<string, string> {
  const libclang = libclangFound()
  const withMaps = (given: string | undefined): string => [given, ...maps].filter(Boolean).join(' ')
  return {
    ...transcriberPlanEnv(platform, arch),
    ...(maps.length === 0 ? {} : { CFLAGS: withMaps(process.env.CFLAGS), CXXFLAGS: withMaps(process.env.CXXFLAGS) }),
    ...(libclang === null ? { WHISPER_DONT_GENERATE_BINDINGS: '1' } : { LIBCLANG_PATH: libclang }),
  }
}

const BUILD_FOLDER = /(?:^|[^\w.\-\\/])(?:\/|[A-Za-z]:[\\/])[^\s"'<>|]*[\\/](?:build[\\/][\w.-]+[-\\/][0-9a-f]{16}[\\/]out|registry[\\/]src|rustlib[\\/]src[\\/]rust)[\\/]/

export function machinePathsIn(bytes: Uint8Array, folders: readonly string[]): string[] {
  const found: string[] = []
  let run = ''
  const settle = (): void => {
    if (run.length >= 8 && (folders.some(folder => folder !== '' && run.includes(folder)) || BUILD_FOLDER.test(run))) found.push(run)
    run = ''
  }
  for (const byte of bytes) {
    if (byte >= 0x20 && byte < 0x7f) run += String.fromCharCode(byte)
    else settle()
  }
  settle()
  return found
}

function pathNeutralEnv(): Record<string, string> {
  const sysroot = runInNativeWorkspace('rustc', ['--print', 'sysroot'], { capture: true }).stdout.trim()
  const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo')
  const remaps = [
    [join(cargoHome, 'registry', 'src'), 'registry'],
    ...(sysroot === '' ? [] : [[join(sysroot, 'lib', 'rustlib', 'src', 'rust'), 'rust']]),
    [ROOT, '.'],
  ]
  const given = process.env.CARGO_ENCODED_RUSTFLAGS !== undefined ? process.env.CARGO_ENCODED_RUSTFLAGS.split('\x1f') : (process.env.RUSTFLAGS ?? '').split(/\s+/)
  return { CARGO_ENCODED_RUSTFLAGS: [...given.filter(flag => flag !== ''), ...remaps.map(([from, to]) => `--remap-path-prefix=${from}=${to}`)].join('\x1f') }
}

interface NativeFacadeRequest {
  features: readonly string[]
  platform?: string
  triple?: string | null
  env?: Record<string, string>
  typedefDir?: string
  verbose?: boolean
  capture?: boolean
}

type NativeFacadeBuild = { ok: true; file: string; ids: Set<string>; outDirs: Map<string, string>; seconds: number } | { ok: false; why: string; stderr: string }

const HANDED_TO_CMAKE = /^(GGML|CMAKE|WHISPER)_/
const COMPILER_FLAGS = ['CMAKE_C_FLAGS', 'CMAKE_CXX_FLAGS']

export function cmakeOffPlan(cmakeCache: string, plan: Record<string, string>, maps: readonly string[] = []): string[] {
  const held = new Map<string, string>()
  for (const line of cmakeCache.split(/\r?\n/)) {
    const entry = /^([A-Za-z0-9_]+):[A-Z]+=(.*)$/.exec(line)
    if (entry !== null) held.set(entry[1]!, entry[2]!)
  }
  const variables = Object.entries(plan).flatMap(([name, wanted]) => {
    if (!HANDED_TO_CMAKE.test(name)) return []
    const built = held.get(name)
    const program = built?.split(/[\\/]/).pop()?.replace(/\.exe$/i, '')
    return built === wanted || program === wanted ? [] : [`${name}=${built ?? 'unset'} where the plan says ${wanted}`]
  })
  const flags = COMPILER_FLAGS.flatMap(name => {
    const given = (held.get(name) ?? '').split(/\s+/)
    return maps.filter(map => !given.includes(map)).map(map => `${name} without ${map}`)
  })
  return [...variables, ...flags]
}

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
    env: { ...pathNeutralEnv(), ...(request.env ?? {}), ...(request.typedefDir === undefined ? {} : { NAPI_TYPE_DEF_TMP_FOLDER: request.typedefDir }) },
  })
  const seconds = (performance.now() - started) / 1000
  if (build.error) return { ok: false, why: `cargo could not be started: ${build.error.message}`, stderr: build.stderr }
  if (build.status !== 0) return { ok: false, why: `cargo build failed (exit ${String(build.status)})`, stderr: build.stderr }
  const ids = new Set<string>()
  const outDirs = new Map<string, string>()
  let file: string | null = null
  for (const line of build.stdout.split('\n')) {
    if (line.startsWith('{"reason":"build-script-executed"')) {
      const ran = JSON.parse(line) as { package_id?: string; out_dir?: string }
      if (ran.package_id !== undefined && ran.out_dir !== undefined) outDirs.set(ran.package_id, ran.out_dir)
    }
    if (!line.startsWith('{"reason":"compiler-artifact"')) continue
    const message = JSON.parse(line) as { package_id?: string; target?: { name: string; kind: string[] }; filenames?: string[] }
    if (message.package_id === undefined) continue
    ids.add(message.package_id)
    if (message.target?.name === NATIVE_FACADE_CRATE && message.target.kind.includes('cdylib')) {
      file = message.filenames?.find(name => name.endsWith(artifact)) ?? file
    }
  }
  if (file === null || !existsSync(file)) return { ok: false, why: `cargo reported success but named no ${artifact}`, stderr: build.stderr }
  return { ok: true, file, ids, outDirs, seconds }
}
