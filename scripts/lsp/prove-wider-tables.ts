import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const ROOT = join(import.meta.dir, '..', '..')
const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'wider-tables-'))
const emptyBin = join(scratch, 'empty-bin')
const shimBin = join(scratch, 'shim-bin')
mkdirSync(emptyBin)
mkdirSync(shimBin)
const originalPath = process.env.PATH
process.env.PATH = emptyBin
process.env.MERCURY_DAP = '1'

const { SERVER_CATALOGUE, probeCatalogueEntry } = await import('../../src/integrations/lsp/serverCatalogue.ts')
const dap = await import('../../src/integrations/debugger/dapClient.ts')
const { GRAMMAR_REGISTRY } = await import('../../src/platform/grammars/grammarRegistry.ts')

let failures = 0
let fixHintNow = ''
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) console.log(`  ok  ${name}`)
  else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}${fixHintNow ? ` — fix: ${fixHintNow}` : ''}`)
  }
}
function section(title: string): void {
  console.log(`\n${title}`)
}
const byId = new Map(SERVER_CATALOGUE.map(entry => [entry.id, entry]))

section('a language-server row for each of the thirteen languages')
fixHintNow = 'SERVER_CATALOGUE in src/integrations/lsp/serverCatalogue.ts holds each row (languages, binaries, rootMarkers, extensionToLanguage, remedy, remedyWin32); fix the row it names'
const expected: Array<[language: string, id: string, binary: string, marker: string, extension: string]> = [
  ['powershell', 'powershell-editor-services', 'pwsh', '*.ps1', '.ps1'],
  ['haskell', 'haskell-language-server', 'haskell-language-server-wrapper', 'stack.yaml', '.hs'],
  ['ocaml', 'ocamllsp', 'ocamllsp', 'dune-project', '.ml'],
  ['scala', 'metals', 'metals', 'build.sbt', '.scala'],
  ['nix', 'nil', 'nil', 'flake.nix', '.nix'],
  ['dart', 'dart', 'dart', 'pubspec.yaml', '.dart'],
  ['gleam', 'gleam', 'gleam', 'gleam.toml', '.gleam'],
  ['prisma', 'prisma-language-server', 'prisma-language-server', 'schema.prisma', '.prisma'],
  ['clojure', 'clojure-lsp', 'clojure-lsp', 'deps.edn', '.clj'],
  ['julia', 'julia-language-server', 'julia', 'Project.toml', '.jl'],
  ['kotlin', 'kotlin-lsp', 'kotlin-lsp', 'build.gradle.kts', '.kt'],
  ['php', 'phpactor', 'phpactor', 'composer.json', '.php'],
  ['elixir', 'expert', 'expert', 'mix.exs', '.ex'],
]
for (const [language, id, binary, marker, extension] of expected) {
  const row = byId.get(id)
  check(
    `${language}: row ${id} probes ${binary}, roots on ${marker}, claims ${extension}, carries a remedy`,
    row !== undefined && row.languages.includes(language) && row.binaries.includes(binary) && row.rootMarkers.includes(marker) && extension in row.extensionToLanguage && row.remedy.length > 0,
    row === undefined ? 'no row' : JSON.stringify({ binaries: row.binaries, rootMarkers: row.rootMarkers, extensions: Object.keys(row.extensionToLanguage) }),
  )
}
check('the earlier kotlin, php and elixir rows still stand beside the new ones', byId.has('kotlin-language-server') && byId.has('intelephense') && byId.has('elixir-ls'))
check('ids are unique', new Set(SERVER_CATALOGUE.map(entry => entry.id)).size === SERVER_CATALOGUE.length)
check('every new row names at least one root marker (none is offered on a binary alone)', expected.every(([, id]) => (byId.get(id)?.rootMarkers.length ?? 0) > 0))
check('the two rows hosted by a language runtime spawn that runtime with an argument vector, never a shell', ['julia-language-server', 'powershell-editor-services'].every(id => (byId.get(id)?.args ?? []).length > 0) && SERVER_CATALOGUE.every(row => !['sh', 'bash', 'zsh', 'cmd', 'cmd.exe'].some(shell => row.binaries.includes(shell))))
const remedyIsClean = (remedy: string): boolean => {
  const primary = remedy.split(' (or ')[0]!.trim()
  const argv = primary.split(/\s+/).filter(Boolean)
  const tool = argv[0] ?? ''
  if (argv.length < 2 || !/^[a-z][a-z0-9.-]*$/i.test(tool) || /^(ships|download|see|use)$/i.test(tool)) return true
  return tool.toLowerCase() !== 'install' && !argv.some(arg => /['"();]/.test(arg))
}
const badRemedies = SERVER_CATALOGUE.flatMap(row => [[row.id, row.remedy], ...(row.remedyWin32 !== undefined ? [[`${row.id} (win32)`, row.remedyWin32]] : [])]).filter(([, remedy]) => !remedyIsClean(remedy!)).map(([id, remedy]) => `${id}: ${remedy}`)
check('every catalogue remedy, on every platform, is either prose (ships/download/see/use) or a clean unquoted argv before (or ...), never starting with install or carrying shell quotes/parentheses', badRemedies.length === 0, badRemedies.join(' | '))
const brewOnWindows = SERVER_CATALOGUE.filter(row => /(^|[\s(])brew\s/.test(row.remedyWin32 ?? row.remedy)).map(row => row.id)
check('no row sends a Windows user to brew: every brew remedy carries a Windows twin the vendor documents (a package manager command or the download road)', brewOnWindows.length === 0, brewOnWindows.join(', '))
check('a Windows twin exists only where the roads differ; the Mac remedy is the default everywhere else', SERVER_CATALOGUE.every(row => row.remedyWin32 === undefined || row.remedyWin32 !== row.remedy))

section('refusals: a table row never installs anything')
fixHintNow = 'probeCatalogueEntry in src/integrations/lsp/serverCatalogue.ts decides detected versus offered from the PATH binary and the root marker; check it and the row in SERVER_CATALOGUE'
const listing: string[] = []
for (const [, id] of expected) {
  const row = byId.get(id)!
  const probe = probeCatalogueEntry(row, scratch, listing)
  check(`${id}: with no binary on PATH the row is neither detected nor offered`, probe.binaryPath === undefined, JSON.stringify(probe))
}
check('an absent binary leaves PATH untouched and the scratch bin empty (nothing was fetched)', readdirSync(emptyBin).length === 0 && readdirSync(shimBin).length === 0)
const shimPath = (name: string): string => join(shimBin, process.platform === 'win32' ? `${name}.cmd` : name)
const plantShim = (name: string): string => {
  const file = shimPath(name)
  writeFileSync(file, process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n')
  if (process.platform !== 'win32') chmodSync(file, 0o755)
  return file
}
const gleamPath = plantShim('gleam')
process.env.PATH = shimBin
const gleam = byId.get('gleam')!
const detectedOnly = probeCatalogueEntry(gleam, scratch, [])
check('a binary without its root marker is detected, not offered', detectedOnly.binaryPath === gleamPath && detectedOnly.rootMatched === false, JSON.stringify(detectedOnly))
const offered = probeCatalogueEntry(gleam, scratch, ['gleam.toml', 'src'])
check('the binary beside gleam.toml is offered', offered.binaryPath === gleamPath && offered.rootMatched === true, JSON.stringify(offered))
const powershell = byId.get('powershell-editor-services')!
check('a PowerShell project is one with a .ps1, .psm1 or .psd1 in the folder', probeCatalogueEntry(powershell, scratch, ['Deploy.ps1']).rootMatched && !probeCatalogueEntry(powershell, scratch, ['README.md']).rootMatched)
process.env.PATH = emptyBin

section('a debug-adapter row where one exists in the wild: dart, kotlin and the elixir-ls adapter')
fixHintNow = 'the adapter table in src/integrations/debugger/client/adapters.ts (resolveAdapter, dormantBuiltinAdapterHints, knownAdapterKeys) must carry the dart, kotlin and elixir rows and name their install while dormant'
const dormant = dap.dormantBuiltinAdapterHints('live')
for (const key of ['dart', 'kotlin', 'elixir']) {
  check(`${key}: absent on this PATH, the adapter is dormant with its install named`, !dap.knownAdapterKeys().includes(key) && dormant.some(row => row.key === key && row.hint.length > 0), JSON.stringify(dormant.map(row => row.key)))
}
for (const [shim, key, extension] of [['dart', 'dart', '.dart'], ['kotlin-debug-adapter', 'kotlin', '.kt'], ['elixir-ls-debugger', 'elixir', '.ex']] as const) {
  plantShim(shim)
  process.env.PATH = shimBin
  const spec = dap.resolveAdapter(key)
  check(`${key}: with ${shim} on PATH the row exists, speaks stdio and owns ${extension}`, spec !== null && spec.command === shim && (spec.connect ?? 'stdio') === 'stdio' && (spec.fileTypes ?? []).includes(extension) && dap.adapterKeyForExtension(extension) === key, JSON.stringify(spec))
  check(`${key}: the row is no longer dormant`, !dap.dormantBuiltinAdapterHints('live').some(row => row.key === key))
  rmSync(shimPath(shim))
  process.env.PATH = emptyBin
}
check(`elixir: the release's own launcher on PATH (${process.platform === 'win32' ? 'debug_adapter.bat' : 'debug_adapter.sh'}) wakes the row`, (() => {
  const launcher = join(shimBin, process.platform === 'win32' ? 'debug_adapter.bat' : 'debug_adapter.sh')
  writeFileSync(launcher, process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n')
  if (process.platform !== 'win32') chmodSync(launcher, 0o755)
  process.env.PATH = shimBin
  const spec = dap.resolveAdapter('elixir')
  rmSync(launcher)
  process.env.PATH = emptyBin
  return spec !== null && spec.command === basename(launcher)
})())
check('dart launches the SDK\'s own adapter verb', (() => {
  plantShim('dart')
  process.env.PATH = shimBin
  const spec = dap.resolveAdapter('dart')
  rmSync(shimPath('dart'))
  process.env.PATH = emptyBin
  return spec?.args.join(' ') === 'debug_adapter'
})())
check('PHP and Bash remain dormant without their dependencies', dap.resolveAdapter('php') === null && dap.resolveAdapter('bash') === null && ['php', 'bash'].every(key => dormant.some(row => row.key === key)))
check('an unknown adapter key still resolves to nothing', dap.resolveAdapter('not-an-adapter') === null)
fixHintNow = 'the adapter start, openTransport in src/integrations/debugger/client/life.ts, must start the launcher findOnPathLocal in client/probes.ts finds; on win32 a batch launcher rides cmd.exe through spawnPlanOf in src/platform/processes/spawnPlan.ts'
const bundledNode = vendoredNodeIn(join(ROOT, 'dist'))
const laneNode = existsSync(bundledNode) ? bundledNode : nodeBinPath({ ...process.env, PATH: originalPath })
const launcherBin = join(scratch, 'launcher-bin')
mkdirSync(launcherBin)
const mockAdapter = join(ROOT, 'scripts', 'dap', 'mock-dap-adapter.mjs')
const launcherName = process.platform === 'win32' ? 'mock-dap.bat' : 'mock-dap'
if (process.platform === 'win32') writeFileSync(join(launcherBin, launcherName), `@echo off\r\n"${laneNode}" "${mockAdapter}" %*\r\n`)
else {
  writeFileSync(join(launcherBin, launcherName), `#!/bin/sh\nexec "${laneNode}" "${mockAdapter}" "$@"\n`)
  chmodSync(join(launcherBin, launcherName), 0o755)
}
const laneBuild = await Bun.build({ entrypoints: [join(import.meta.dir, 'adapter-launcher-lane.ts')], target: 'node', format: 'esm', outdir: scratch, naming: 'adapter-launcher-lane.mjs' })
const lane = laneBuild.success ? spawnSync(laneNode, [join(scratch, 'adapter-launcher-lane.mjs'), 'mock-dap'], { encoding: 'utf8', env: { ...process.env, PATH: [launcherBin, originalPath ?? ''].join(delimiter) }, timeout: 60_000, windowsHide: true }) : null
const laneLine = lane === null ? laneBuild.logs.map(String).join(' ') : (lane.stdout ?? '').trim().split('\n').at(-1) ?? ''
check(`a launcher on PATH (${launcherName}) starts as the adapter under ${laneNode === bundledNode ? "the bundle's node" : `node (${laneNode})`} and answers initialize; bun finds a .bat by its bare name, node does not`, laneLine.includes('"answered":true'), `${laneLine} ${lane?.stderr ?? ''}`.trim().slice(0, 400))

section('a grammar row only for a grammar the build already carries')
fixHintNow = 'GRAMMAR_REGISTRY in src/platform/grammars/grammarRegistry.ts must carry one row per wasm in vendor/grammars.lock.json and in the editor pack, and none the build lacks'
const registryWasms = new Set(GRAMMAR_REGISTRY.map(entry => entry.wasm))
const lock = JSON.parse(readFileSync(join(ROOT, 'vendor/grammars.lock.json'), 'utf8')) as { grammars?: Array<{ wasm: string }>; files?: Array<{ wasm: string }> }
const lockWasms = (lock.grammars ?? lock.files ?? []).map(entry => entry.wasm)
check('every cherry-picked grammar wasm has a registry row', lockWasms.length > 0 && lockWasms.every(wasm => registryWasms.has(wasm)), lockWasms.filter(wasm => !registryWasms.has(wasm)).join(', '))
let packWasms: string[] = []
try {
  packWasms = readdirSync(join(ROOT, 'node_modules/@vscode/tree-sitter-wasm/wasm')).filter(name => /^tree-sitter-.+\.wasm$/.test(name))
} catch {
  packWasms = []
}
check('every grammar wasm of the editor pack has a registry row (nothing the build carries is unmapped)', packWasms.length > 0 && packWasms.every(wasm => registryWasms.has(wasm)), packWasms.filter(wasm => !registryWasms.has(wasm)).join(', '))
check('the registry names no wasm the build does not carry', [...registryWasms].every(wasm => lockWasms.includes(wasm) || packWasms.includes(wasm)), [...registryWasms].filter(wasm => !lockWasms.includes(wasm) && !packWasms.includes(wasm)).join(', '))

process.env.PATH = originalPath
rmSync(scratch, { recursive: true, force: true })
if (failures > 0) {
  console.error(`\nprove-wider-tables: RED (${failures})`)
  process.exit(1)
}
console.log('\nprove-wider-tables: GREEN')
