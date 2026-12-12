import { existsSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parse } from 'jsonc-parser'
import picomatch from 'picomatch'
import { probeBuiltinPyright } from '../../../integrations/lsp/pyrightLane.js'
import { buildCppProjectProfile } from '../../../integrations/ide/cppProjectProfile.js'
import { nativePathToShell, toPosixSeparators } from '../../../platform/host-os/paths.js'
import { whichSync } from '../../../platform/processes/which.js'
import { goEntries } from './go.js'
import { readToml } from './toml.js'
import { inside, readWorkspaceText, workspaceFiles, type ReadScope } from './files.js'

export type ProjectCheck = { cwd: string; source: 'tsc' | 'cargo' | 'go build' | 'go vet' | 'pyright' | 'cmake'; argv: string[]; missing?: string }

export async function cargoDiagnosticRoot(cwd: string, scope: ReadScope): Promise<string> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const path = join(dir, 'Cargo.toml')
    if (scope.allow && !scope.allow(path)) break
    if (existsSync(path)) {
      const { tables, pairs } = await readToml(await readWorkspaceText(path, scope))
      const workspace = pairs.find(row => row.key.join('.') === 'package.workspace')?.values[0]
      if (dir === cwd && workspace) return resolve(dir, workspace)
      if (tables.some(key => key[0] === 'workspace')) {
        const member = toPosixSeparators(relative(dir, cwd))
        const excluded = pairs.find(row => row.key.join('.') === 'workspace.exclude')?.values
        return excluded?.some(pattern => picomatch.isMatch(member, pattern)) ? cwd : dir
      }
    }
    if (dirname(dir) === dir) break
  }
  return cwd
}

function pyright(cwd: string): ProjectCheck {
  const cli = join(cwd, 'node_modules', 'pyright', 'index.js')
  const probe = probeBuiltinPyright()
  const node = nativePathToShell(process.execPath)
  if (existsSync(cli)) return { cwd, source: 'pyright', argv: [node, './node_modules/pyright/index.js', '--outputjson'] }
  if (probe.entry && probe.source !== 'path') {
    const entry = probe.entryArgs?.length
      ? [probe.entry, ...probe.entryArgs.slice(0, -1), 'index.js']
      : [join(dirname(probe.entry), 'index.js')]
    if (existsSync(entry[0]!)) return { cwd, source: 'pyright', argv: [node, ...entry.map(path => nativePathToShell(path)), '--outputjson'] }
  }
  return { cwd, source: 'pyright', argv: ['pyright', '--outputjson'], ...(!whichSync('pyright') ? { missing: 'Pyright not found; install with npm install --save-dev pyright' } : {}) }
}

async function goModules(cwd: string, work: boolean, recursive: boolean, scope: ReadScope, skipped: string[]): Promise<string[]> {
  if (work) {
    const dirs = new Set<string>()
    const text = await readWorkspaceText(join(cwd, 'go.work'), scope)
    for (const [name] of goEntries(text, 'use')) {
      if (!name || /[\x00-\x1f]/.test(name)) {
        skipped.push('go.work contains an invalid module path')
        continue
      }
      const dir = await realpath(resolve(cwd, name)).catch(() => undefined)
      if (!dir || !inside(cwd, dir) || !existsSync(join(dir, 'go.mod')) || (scope.allow && !scope.allow(dir))) {
        skipped.push(`${name}: go.work member missing or outside the readable project; pass its directory explicitly`)
      } else dirs.add(dir)
    }
    if (!dirs.size && !skipped.length) skipped.push(`${cwd}: no modules listed in go.work`)
    return [...dirs]
  }
  if (!recursive) return [cwd]
  return (await workspaceFiles(cwd, name => name === 'go.mod', scope, skipped)).map(file => dirname(file))
}

export async function checksFor(path: string, scope: ReadScope, skipped: string[]): Promise<ProjectCheck[]> {
  const folder = (await stat(path)).isDirectory()
  const cwd = folder ? path : dirname(path)
  const wants = (name: string): boolean => (folder || basename(path) === name) && existsSync(join(cwd, name))
  const plans: ProjectCheck[] = []
  if (wants('tsconfig.json')) {
    const config: unknown = parse(await readWorkspaceText(join(cwd, 'tsconfig.json'), scope), [], { allowTrailingComma: true })
    const build = !!config && typeof config === 'object' && 'references' in config && Array.isArray(config.references) && config.references.length > 0
    const bin = existsSync(join(cwd, 'node_modules/.bin/tsc')) ? './node_modules/.bin/tsc' : 'tsc'
    plans.push({ cwd, source: 'tsc', argv: [bin, ...(build ? ['-b'] : ['-p', 'tsconfig.json', '--noEmit']), '--pretty', 'false'],
      ...(bin === 'tsc' && !whichSync(bin) ? { missing: 'tsc not found; install with npm install --save-dev typescript' } : {}) })
  }
  if (wants('Cargo.toml')) plans.push({ cwd, source: 'cargo', argv: ['cargo', 'check', '--workspace', '--all-targets', '--message-format=json'],
    ...(!whichSync('cargo') ? { missing: 'cargo not found; install the Rust toolchain from https://rustup.rs' } : {}) })
  if (wants('go.work') || wants('go.mod')) {
    const missing = whichSync('go') ? {} : { missing: 'Go not found; install the toolchain from https://go.dev/dl/' }
    for (const dir of await goModules(cwd, wants('go.work'), folder, scope, skipped)) {
      plans.push({ cwd: dir, source: 'go build', argv: ['go', 'build', './...'], ...missing }, { cwd: dir, source: 'go vet', argv: ['go', 'vet', './...'], ...missing })
    }
  }
  if (wants('pyproject.toml') || wants('pyrightconfig.json') || wants('setup.py') || wants('setup.cfg')) plans.push(pyright(cwd))
  if (wants('CMakeLists.txt') || wants('CMakeCache.txt') || wants('compile_commands.json')) {
    const dirs = existsSync(join(cwd, 'CMakeCache.txt')) ? [cwd] : buildCppProjectProfile(cwd).buildDirs.filter(dir => dir.configured && inside(cwd, dir.path)).map(dir => dir.path)
    if (dirs.length === 1) {
      plans.push({ cwd: dirs[0]!, source: 'cmake', argv: ['cmake', '--build', '.'], ...(!whichSync('cmake') ? { missing: 'CMake not found; install from https://cmake.org/download/' } : {}) })
    } else if (dirs.length) skipped.push(`multiple CMake builds; pass one of ${dirs.map(dir => relative(cwd, dir)).join(', ')}`)
    else skipped.push(`${cwd}: no configured CMake build; configure with cmake -S . -B build or pass the configured directory`)
  }
  return plans
}
