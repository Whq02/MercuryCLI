#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { relativeSlashed } from '../lib/platformPath.ts'
import { RETIRED_ENGINE_COMMAND, RETIRED_ENGINE_ENV, RETIRED_ENGINE_MODEL, RETIRED_ENGINE_POD_RECIPE, RETIRED_ENGINE_PROBE_KIND, RETIRED_ENGINE_SPELLINGS } from './forbidden-retired-engine.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const LIST = 'scripts/identity/forbidden-retired-engine.ts'
const PASSED_OVER = [LIST, 'src/commands/update-notes', 'scripts/gate/gate-ledger.jsonl']
const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'retired-engine-home-')))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.MERCURY_HOME
delete process.env.MERCURY_HOST_RECIPES_FILE

let failures = 0
let checks = 0
function check(label: string, ok: boolean, fix: string, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${fix}`}`)
}
const section = (title: string): void => console.log(`\n${title}`)

section('§1 no file of the product or its proofs holds a retired spelling')
{
  const forbidden = RETIRED_ENGINE_SPELLINGS.map(word => word.toLowerCase())
  const walked: string[] = []
  const files: string[] = []
  const walk = (path: string): void => {
    const rel = relativeSlashed(ROOT, path)
    if (PASSED_OVER.includes(rel)) return
    walked.push(rel)
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path, { withFileTypes: true })) if (!entry.isSymbolicLink()) walk(join(path, entry.name))
    } else files.push(rel)
  }
  for (const root of ['src', 'scripts', 'assets', 'build.ts']) walk(resolve(ROOT, root))
  const asked = spawnSync('git', ['-C', ROOT, 'check-ignore', '-z', '--stdin'], { input: walked.join('\0'), encoding: 'utf8', maxBuffer: 1 << 28 })
  const ignored = new Set(asked.status === 0 ? asked.stdout.split('\0') : [])
  const underIgnored = (rel: string): boolean => rel.split('/').some((_, at, parts) => ignored.has(parts.slice(0, at + 1).join('/')))
  const hits = files.filter(rel => !underIgnored(rel) && (forbidden.some(word => rel.toLowerCase().includes(word)) || forbidden.some(word => readFileSync(join(ROOT, rel), 'latin1').toLowerCase().includes(word))))
  check(`${files.length} files under src, scripts, assets and build.ts read: none holds one, in its path or its text`, hits.length === 0, `each listed file holds a spelling from RETIRED_ENGINE_SPELLINGS in ${LIST}: take the word out of it (passed over: the list itself, the release pages under src/commands/update-notes, which may say what was removed, and the gate's record of past runs in scripts/gate/gate-ledger.jsonl)`, hits.join(', '))
}

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()

section('§2 the retired command, probe kind, model, flags and recipe take the road any unknown one takes')
{
  const commands = await import('../../src/commands/catalogue/commands.ts')
  const slash = await import('../../src/engine/user-input/processSlashCommand.tsx')
  const roster = [...commands.builtinCommands()]
  const shape = (line: string, name: string): string => line.replace(`/${name}`, '/<name>').replace(/ — closest: \/[\w:-]+/, '')
  const line = slash.unknownCommandLine(RETIRED_ENGINE_COMMAND, roster)
  check('the command is no command and no alias, and typed it answers as a name Mercury never had', commands.findCommand(RETIRED_ENGINE_COMMAND, roster) === undefined && roster.every(command => !(command.aliases ?? []).includes(RETIRED_ENGINE_COMMAND)) && shape(line, RETIRED_ENGINE_COMMAND) === shape(slash.unknownCommandLine('frobnicate', roster), 'frobnicate'), 'the roster is builtinCommands in src/commands/catalogue/commands.ts and the sentence unknownCommandLine in src/engine/user-input/processSlashCommand.tsx: give the name no row, alias or sentence of its own', line)

  const discovery = await import('../../src/models/roads/local/localDiscovery.ts')
  const targets = discovery.localProbeTargets({ MERCURY_LOCAL_PROBE_TARGETS: `${RETIRED_ENGINE_PROBE_KIND}=http://127.0.0.1:9,llamacpp=http://127.0.0.1:8081` })
  check('a probe target of the retired kind is dropped as any unknown kind is; the target beside it is read', JSON.stringify(targets) === JSON.stringify([{ kind: 'llamacpp', root: 'http://127.0.0.1:8081' }]) && JSON.stringify(discovery.localProbeTargets({ MERCURY_LOCAL_PROBE_TARGETS: 'frobnicate=http://127.0.0.1:9,llamacpp=http://127.0.0.1:8081' })) === JSON.stringify(targets), 'localProbeTargets in src/models/roads/local/localDiscovery.ts reads a kind through isKind: keep the retired kind out of KINDS', JSON.stringify(targets))

  mkdirSync(join(HOME, 'local-setup'), { recursive: true })
  writeFileSync(join(HOME, 'local-setup', 'gguf-servers.json'), JSON.stringify([{ root: 'http://127.0.0.1:8080', kind: RETIRED_ENGINE_PROBE_KIND }, { root: 'http://127.0.0.1:8081', kind: 'llamacpp' }]) + '\n')
  const servers = await import('../../src/models/local-setup/ggufServers.ts')
  check('a remembered server of the retired kind is not read; the row beside it is', JSON.stringify(servers.rememberedServerTargets()) === JSON.stringify([{ kind: 'llamacpp', root: 'http://127.0.0.1:8081' }]), 'entryOf in src/models/local-setup/ggufServers.ts skips a row whose kind is not in KINDS: keep the retired kind out of it', JSON.stringify(servers.rememberedServerTargets()))

  const admit = await import('../../src/daemon/concourse-workers/admitModel.ts')
  const never = 'local/frobnicate-1b'
  check('the removed model is a local model nobody serves: the sentence any unserved local model gets, and no record', admit.localModelNotServedNote(RETIRED_ENGINE_MODEL).replace(RETIRED_ENGINE_MODEL, '<id>') === admit.localModelNotServedNote(never).replace(never, '<id>') && discovery.localModelRecord(`${RETIRED_ENGINE_PROBE_KIND}/${RETIRED_ENGINE_MODEL.slice(6)}`) === undefined, 'localModelNotServedNote in src/daemon/concourse-workers/admitModel.ts and localModelRecord in src/models/roads/local/localDiscovery.ts: no sentence and no record for a removed model', admit.localModelNotServedNote(RETIRED_ENGINE_MODEL))

  const flags = await import('../../src/platform/substrate/flagRegistry.ts')
  const known = Object.keys(RETIRED_ENGINE_ENV).filter(name => flags.getFlagSpec(name) !== undefined)
  check('the retired flags are in no registry row, so nothing reads their values', known.length === 0, 'FLAG_REGISTRY in src/platform/substrate/flagRegistry.ts and its rows under src/platform/substrate/flags: remove the row', known.join(', '))

  const recipesFile = await import('../../src/models/hosting/recipesFile.ts')
  const { HOST_RECIPES } = await import('../../src/models/hosting/recipes.ts')
  const kept = HOST_RECIPES.find(recipe => recipe.engine === 'llamacpp')!
  const priv = join(HOME, 'private-recipes-of-an-earlier-release.json')
  writeFileSync(priv, JSON.stringify({ version: 1, publishedAt: '2026-11-04', recipes: [RETIRED_ENGINE_POD_RECIPE, { ...kept, id: 'kept-row' }] }))
  const inspected = recipesFile.inspectPrivateHostRecipes(priv)
  check('a private recipes file with a row of the retired engine: that row is refused by number and id, the row beside it is read', inspected.recipes.map(recipe => recipe.id).join(',') === 'kept-row' && inspected.errors.length === 1 && inspected.errors[0]!.startsWith(`Row 1 (${RETIRED_ENGINE_POD_RECIPE.id}) · engine: `), 'inspectPrivateHostRecipes in src/models/hosting/recipesFile.ts reads row by row through hostRecipeSchema: keep the retired engine out of its enum and the other rows read', JSON.stringify(inspected))
  mkdirSync(join(HOME, 'host'), { recursive: true })
  writeFileSync(recipesFile.hostRecipesCachePath(), JSON.stringify({ checkedAt: Date.now(), url: 'https://example.invalid/recipes.json', document: { version: recipesFile.HOST_RECIPES_FILE_VERSION + 1, publishedAt: '2026-12-01', recipes: [RETIRED_ENGINE_POD_RECIPE, ...HOST_RECIPES] } }))
  const dropped: string[] = []
  const current = recipesFile.currentHostRecipes({ onDrop: (index, reason) => dropped.push(`${index}: ${reason}`) })
  check('a fetched recipes file a release ago cached, newer than the shipped one and holding a row of the retired engine: that row is dropped, every other row is read', current.length === HOST_RECIPES.length && !current.some(recipe => recipe.id === RETIRED_ENGINE_POD_RECIPE.id) && dropped.length === 1 && dropped[0]!.startsWith('0: engine: '), 'parseHostRecipesDocument in src/models/hosting/recipesFile.ts drops a row hostRecipeSchema refuses and keeps the rest', JSON.stringify({ rows: current.length, dropped }))
  writeFileSync(recipesFile.hostRecipesCachePath(), JSON.stringify({ checkedAt: Date.now(), url: 'https://example.invalid/recipes.json', document: { version: recipesFile.HOST_RECIPES_FILE_VERSION - 1, publishedAt: '2026-11-04', recipes: [RETIRED_ENGINE_POD_RECIPE, ...HOST_RECIPES] } }))
  const older: string[] = []
  const shipped = recipesFile.currentHostRecipes({ onDrop: (index, reason) => older.push(`${index}: ${reason}`) })
  check("the catalogue the last release fetched, older than the shipped file, is not read at all: its row of the retired engine does not come back", shipped.length === HOST_RECIPES.length && !shipped.some(recipe => recipe.id === RETIRED_ENGINE_POD_RECIPE.id) && older.length === 0, 'catalogueHostRecipes in src/models/hosting/recipesFile.ts ignores a cached document whose version is not above HOST_RECIPES_FILE_VERSION: the shipped file goes out under a version above the last published one', JSON.stringify({ rows: shipped.length, older }))
}

rmSync(HOME, { recursive: true, force: true })
console.log(`\nprove-retired-engine-gone: ${failures === 0 ? `ALL PASS (${checks} checks)` : `${failures} of ${checks} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
