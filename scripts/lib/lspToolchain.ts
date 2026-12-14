import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join } from 'node:path'

export function goProofEnvironment(home: string, cacheRoot: string, temp: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT,
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    TEMP: temp, TMP: temp, TMPDIR: temp,
    GOCACHE: join(cacheRoot, 'build'), GOPATH: join(cacheRoot, 'path'), GOMODCACHE: join(cacheRoot, 'modules'),
    GOENV: 'off', GOTOOLCHAIN: 'local', GOPROXY: 'off',
  }
}

export function lspToolchain(scratch: string, path: string) {
  const cargoHome = join(scratch, 'cargo')
  const probe = (binary: string, args: string[], extra: NodeJS.ProcessEnv = {}): string | undefined => {
    const env = { PATH: path, HOME: scratch, USERPROFILE: scratch, SYSTEMROOT: process.env.SYSTEMROOT, CARGO_HOME: cargoHome, RUSTUP_AUTO_INSTALL: '0', ...extra }
    const run = spawnSync(binary, args, { cwd: scratch, env, encoding: 'utf8', timeout: 10_000, windowsHide: true })
    return run.status === 0 ? run.stdout.trim() : undefined
  }
  function installedRust() {
    const compiler = Bun.which('rustc')
    if (!compiler) return
    const root = probe(compiler, ['--print', 'sysroot'], {
      RUSTUP_HOME: process.env.RUSTUP_HOME || join(homedir(), '.rustup'),
      ...(process.env.RUSTUP_TOOLCHAIN ? { RUSTUP_TOOLCHAIN: process.env.RUSTUP_TOOLCHAIN } : {}),
    })
    if (!root || !isAbsolute(root)) return
    const bin = join(root, 'bin')
    const executable = (name: string) => join(bin, process.platform === 'win32' ? `${name}.exe` : name)
    const rustc = probe(executable('rustc'), ['--version'])
    const cargo = probe(executable('cargo'), ['--version'])
    if (!rustc || !cargo) return
    return { name: `${basename(root)}: ${rustc}, ${cargo}`, env: { PATH: bin + delimiter + path, RUSTC: executable('rustc'), CARGO_HOME: cargoHome, CARGO_NET_OFFLINE: 'true', CARGO_BUILD_JOBS: '1' } }
  }
  const rust = installedRust()
  const env = rust?.env ?? { PATH: path }
  const available = (command: string, args: string[]): boolean => {
    const program = Bun.which(command, { PATH: env.PATH })
    return !!program && probe(program, args, env) !== undefined
  }
  return { rust: rust?.name, env, available }
}
