#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { removeScratch } from '../lib/removeScratch.ts'
import { bundledMetadata } from '../../src/integrations/extensions/bundled/content.generated.ts'
import { shippedFilesOf } from '../../src/integrations/extensions/bundled/index.ts'
import { bundledAssetFile } from '../../src/platform/product/bundledAsset.ts'
import { bundledTexts } from '../vendor/bundledAssets.ts'
import { readDistCliText } from '../lib/copyDistChunks.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
const scratch = mkdtempSync(join(tmpdir(), 'mercury-ext-bundled-'))
const home = join(scratch, 'home')
const cwd = join(scratch, 'project')
mkdirSync(home, { recursive: true })
mkdirSync(cwd, { recursive: true })

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail : ''}`)
}

if (!existsSync(DIST)) {
  console.log('  – dist/mercury.mjs absent — build first: bun run build.ts')
  process.exit(1)
}

const FIXTURE = join(import.meta.dir, 'fixtures', 'fixture-bundled')
const FIXTURE_GATED = join(import.meta.dir, 'fixtures', 'fixture-bundled-gated')
const FIXTURE_NEEDS = join(import.meta.dir, 'fixtures', 'fixture-bundled-needs')

function run(args: string[], env: Record<string, string> = {}): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('node', [DIST, ...args], {
      encoding: 'utf8',
      cwd,
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_ENV: undefined as never,
        CI: undefined as never,
        MERCURY_CONFIG_DIR: home,
        MERCURY_CREDENTIAL_STORE: 'file',
        ...env,
      },
    })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    const failed = error as { status?: number | null; stdout?: string; stderr?: string }
    return { code: failed.status ?? 1, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' }
  }
}
const withFixture = { MERCURY_EXTENSIONS_BUNDLED_FIXTURE: FIXTURE }

console.log('============================================================')
console.log(' bundled extensions — pre-installed, same manifest (built artifact)')
console.log('============================================================')

console.log('[6] the three Craft extensions ship without application binaries (read on a platform with a release; the no-release reading is prove-bundled-platform-quiet)')
{
  const bare = run(['extensions', 'list', '--json'], { MERCURY_CRAFT_PLATFORM: 'linux-x64' })
  check('list --json exits 0', bare.code === 0, 'node dist/mercury.mjs extensions list --json must exit 0 (the extensions verb in src/integrations/extensions/cli.ts); ' + bare.stderr.slice(0, 200))
  const parsed = JSON.parse(bare.stdout.slice(bare.stdout.indexOf('{'))) as { extensions: Array<{ name: string; from: string; health: { outcome: string } | null; path: string }> }
  const shipped = parsed.extensions.filter(e => e.from === 'mercury')
  check('exactly FilmCraft, PhotoCraft, LightCraft and the off-by-default media and paraphrase bundles are bundled', JSON.stringify(shipped.map(e => e.name).sort()) === JSON.stringify(['filmcraft', 'lightcraft', 'mercury-media', 'paraphrase', 'photocraft']), 'the shipped list comes from bundledRoster in src/integrations/extensions/bundled/index.ts; read: ' + JSON.stringify(shipped.map(e => e.name).sort()))
  const bundled = shipped.filter(e => e.name !== 'mercury-media' && e.name !== 'paraphrase')
  for (const entry of bundled) {
    const manifest = JSON.parse(readFileSync(join(entry.path, 'mercury-extension.json'), 'utf8'))
    check(`${entry.name}: one server and one skill directory`, Object.keys(manifest.contributes.servers).length === 1 && manifest.contributes.skills.length === 1, 'fix contributes in the bundled mercury-extension.json of ' + entry.name + ' so it names one server and one skills directory')
    check(`${entry.name}: loads without an installed app`, entry.health?.outcome === 'loads', 'computeHealth in src/integrations/extensions/health.ts read ' + JSON.stringify(entry.health) + '; a bundled Craft extension must load before any application is installed')
    check(`${entry.name}: no application was installed at discovery`, !existsSync(join(home, 'extensions', 'data', `${entry.name}@mercury`, 'runtime')), 'bundled discovery must not create the extension data runtime folder; see bundledRoster and materialize in src/integrations/extensions/bundled/index.ts')
  }
}

console.log('[1] the fixture bundled extension: <name>@mercury, approved, on')
{
  const listed = run(['extensions', 'list', '--json'], withFixture)
  check('list --json exits 0', listed.code === 0, 'node dist/mercury.mjs extensions list --json must exit 0 with the fixture bundled root; ' + listed.stderr.slice(0, 200))
  const parsed = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('{'))) as { extensions: Array<{ id: string; from: string; approved: boolean; state: string; trust: string; health: { outcome: string } | null }> }
  const row = parsed.extensions.find(e => e.id === 'bundle-probe@mercury')
  check('the row is bundle-probe@mercury', row !== undefined, 'bundledRoster in src/integrations/extensions/bundled/index.ts must list the fixture named by MERCURY_EXTENSIONS_BUNDLED_FIXTURE; rows read: ' + parsed.extensions.map(e => e.id).join(','))
  check('installing Mercury is the approval (approved without a card)', row?.approved === true, 'recordBundledApproval in src/integrations/extensions/install.ts must approve a bundled row at first boot')
  check('on by its default with honest health', row?.trust === 'on' && row?.health?.outcome === 'loads', 'a bundled row defaults on with health loads (bundledRoster in src/integrations/extensions/bundled/index.ts, computeHealth in src/integrations/extensions/health.ts); row: ' + JSON.stringify(row))
  const record = JSON.parse(readFileSync(join(home, 'extensions', 'installed.json'), 'utf8')) as Record<string, { approval: { at: string } | null; label: string }>
  check('the first-boot approval record is on file', record['bundle-probe@mercury']?.approval !== null && record['bundle-probe@mercury']?.label === 'mercury', 'recordBundledApproval in src/integrations/extensions/install.ts must write an approved record with label mercury to installed.json')
}

console.log('[2] disable writes the settings key; enable restores')
{
  const off = run(['extensions', 'disable', 'bundle-probe@mercury'], withFixture)
  check('disable exits 0', off.code === 0, 'extensions disable must exit 0 for a bundled id (src/integrations/extensions/cli.ts); ' + off.stderr.slice(0, 120))
  const settings = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as { extensions?: { enabled?: Record<string, boolean> } }
  check('the switch lives under extensions.enabled["bundle-probe@mercury"]', settings.extensions?.enabled?.['bundle-probe@mercury'] === false, 'extensions disable must write false under extensions.enabled in settings.json (src/integrations/extensions/cli.ts and install.ts)')
  const listed = run(['extensions', 'list', '--json'], withFixture)
  const parsed = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('{'))) as { extensions: Array<{ id: string; trust: string }> }
  check('the row reads off', parsed.extensions.find(e => e.id === 'bundle-probe@mercury')?.trust === 'off', 'a disabled bundled row must read trust off in extensions list --json (src/integrations/extensions/cli.ts)')
  const on = run(['extensions', 'enable', 'bundle-probe@mercury'], withFixture)
  check('enable exits 0 and restores', on.code === 0, 'extensions enable must exit 0 for a bundled id (src/integrations/extensions/cli.ts); ' + on.stderr.slice(0, 120))
  const probeAbout = (JSON.parse(readFileSync(join(FIXTURE, 'bundle-probe', 'mercury-extension.json'), 'utf8')) as { description: string }).description
  check("enable prints the extension's own description on one line, word for word", on.stdout.split('\n').some(line => line.includes(probeAbout)), 'enableVerb in src/integrations/extensions/cli.ts prints the manifest description of the extension it switched on, after the switch line; stdout: ' + on.stdout.slice(0, 240))
}

console.log('[3] a bundled row cannot be uninstalled or updated')
{
  const un = run(['extensions', 'uninstall', 'bundle-probe@mercury', '--yes'], withFixture)
  check('uninstall refuses with the reason (exit 1)', un.code === 1 && (un.stderr + un.stdout).includes('bundled'), 'uninstall of a mercury-labelled id must refuse with exit 1 naming bundled (src/integrations/extensions/install.ts); ' + (un.stderr + un.stdout).slice(0, 160))
  const up = run(['extensions', 'update', 'bundle-probe@mercury'], withFixture)
  check('update refuses: it updates with Mercury', up.code === 1 && (up.stderr + up.stdout).includes('updates with Mercury'), 'update of a mercury-labelled id must refuse with exit 1 saying it updates with Mercury (update in src/integrations/extensions/install.ts); ' + (up.stderr + up.stdout).slice(0, 160))
}

console.log('[4] an availability predicate answering false removes the row entirely')
{
  const listed = run(['extensions', 'list', '--json'], { MERCURY_EXTENSIONS_BUNDLED_FIXTURE: FIXTURE_GATED })
  const parsed = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('{'))) as { extensions: Array<{ id: string }> }
  check('no row, no ghost', !parsed.extensions.some(e => e.id === 'gated-probe@mercury'), 'bundledRoster in src/integrations/extensions/bundled/index.ts must drop a row whose isAvailable answers false; rows read: ' + JSON.stringify(parsed.extensions.map(e => e.id)))
}

console.log('[5] a bundled extension with an unmet need reads partial with the reason')
{
  const listed = run(['extensions', 'list', '--json'], { MERCURY_EXTENSIONS_BUNDLED_FIXTURE: FIXTURE_NEEDS })
  const parsed = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('{'))) as { extensions: Array<{ id: string; health: { outcome: string; reasons: string[] } | null }> }
  const row = parsed.extensions.find(e => e.id === 'needs-probe@mercury')
  check('the row reads partial', row?.health?.outcome === 'partial', 'computeHealth in src/integrations/extensions/health.ts must read partial when a need is unmet; row: ' + JSON.stringify(row))
  check('the reason names the missing binary', row?.health?.reasons.some(r => r === 'fixture-binary-that-does-not-exist not on PATH') === true, 'the missing-binary reason is written by resolveContributions in src/integrations/extensions/load/contributions.ts; reasons: ' + JSON.stringify(row?.health?.reasons))
}

console.log('[7] the built bundle carries the new literals and none of the retired ones')
{
  const dist = readDistCliText(dirname(DIST))
  const J = (...parts: string[]): string => parts.join('')
  for (const literal of ['mercury-extension.json', 'mercury-extensions.json', 'MERCURY_EXTENSION_ROOT', 'MERCURY_EXTENSION_DATA'] as const) {
    check(`dist carries ${literal}`, dist.includes(literal), 'dist/mercury.mjs lacks ' + literal + '; rebuild with bun run build.ts, and if it is still missing restore the literal in src/integrations/extensions')
  }
  check('dist carries the ext: server prefix helper', dist.includes(J('ext', ':')), 'dist/mercury.mjs lacks the ext: server prefix (SERVER_PREFIX in src/integrations/extensions/manifest.ts); rebuild with bun run build.ts')
  check('dist carries the record files', dist.includes('installed.json') && dist.includes('sources.json'), 'dist/mercury.mjs lacks the record file names (src/integrations/extensions/paths.ts); rebuild with bun run build.ts')
  for (const [label, needle] of [
    ['the retired manifest dir', J('.mercury', '-plug', 'in')],
    ['the retired registry file', J('known_', 'market', 'places.json')],
    ['the retired installed table', J('installed_', 'plug', 'ins.json')],
    ['the retired enabled key', J('enabled', 'Plug', 'ins')],
    ['the retired extension-server prefix helper', J('plug', 'in:${')],
  ] as const) {
    check(`dist ships no ${label}`, !dist.includes(needle), 'dist/mercury.mjs still carries ' + label + '; remove it from src, then rebuild with bun run build.ts')
  }
}

console.log('[8] enable prints the description of the bundled extension that sends text out')
{
  const about = bundledMetadata.paraphrase!.manifest.description
  const on = run(['extensions', 'enable', 'paraphrase@mercury'])
  check('enable paraphrase@mercury exits 0', on.code === 0, 'extensions enable must exit 0 for paraphrase@mercury (enableVerb in src/integrations/extensions/cli.ts); ' + on.stderr.slice(0, 160))
  check("and prints paraphrase's manifest description on one line, word for word", on.stdout.split('\n').some(line => line.includes(about)), 'enableVerb in src/integrations/extensions/cli.ts prints the manifest description of the extension it switched on, after the switch line; stdout: ' + on.stdout.slice(0, 240))
  const off = run(['extensions', 'disable', 'paraphrase@mercury'])
  check('disable paraphrase@mercury puts it back off', off.code === 0, 'extensions disable must exit 0 for paraphrase@mercury (disableVerb in src/integrations/extensions/cli.ts); ' + off.stderr.slice(0, 160))
}

console.log('[9] each bundled extension ships its files beside the bundle, not inside it')
{
  const distDir = dirname(DIST)
  const bundles = readdirSync(distDir).filter(name => name.endsWith('.mjs')).map(name => readFileSync(join(distDir, name), 'utf8'))
  for (const [name, metadata] of Object.entries(bundledMetadata)) {
    const asset = bundledAssetFile(distDir, `extensions/${name}-${metadata.digest}.json`)
    const shipped = existsSync(asset) ? zstdDecompressSync(readFileSync(asset)).toString('utf8') : ''
    check(`${name}: ${relative(ROOT, asset)} holds its files, with the digest the bundle records`, createHash('sha256').update(shipped).digest('hex').slice(0, 16) === metadata.digest, `${shipped === '' ? 'the file is missing' : 'the file holds other files'}; vendorBundledAssets in scripts/vendor/bundledAssets.ts writes it when bun run build.ts runs`)
    const texts = Object.entries(shippedFilesOf(name) ?? {}).flatMap(([path, value]) => (typeof value === 'string' && path !== 'mercury-extension.json' && !/notice|licen[cs]e/i.test(path) ? [value] : []))
    const run = texts.flatMap(text => text.split(/[^ !#%&(-[\]-_a-~]+/)).reduce((longest, part) => (part.length > longest.length ? part : longest), '')
    check(`${name}: the bundle carries none of them`, run.length >= 64 && !bundles.some(bundle => bundle.includes(run)), `dist ${run.length < 64 ? 'cannot be searched for' : 'carries'} ${JSON.stringify(run.slice(0, 60))}; the files of ${name} are read through shippedFilesOf in src/integrations/extensions/bundled/index.ts, which no module may bypass by importing them`)
  }
}

console.log('[10] the documentation pages and the changelog ship beside the bundle, not inside it')
{
  const distDir = dirname(DIST)
  const bundles = readdirSync(distDir).filter(name => name.endsWith('.mjs')).map(name => readFileSync(join(distDir, name), 'utf8'))
  const { docPages, changelog } = bundledTexts(ROOT)
  for (const { name, text } of [docPages, changelog]) {
    const asset = bundledAssetFile(distDir, name)
    const shipped = existsSync(asset) ? zstdDecompressSync(readFileSync(asset)).toString('utf8') : ''
    check(`${relative(ROOT, asset)} holds this tree's text, under the name the bundle reads`, shipped === text && bundles.some(bundle => bundle.includes(name)), `${shipped === '' ? 'the file is missing' : shipped === text ? 'no bundle names it' : 'the file holds other text'}; build.ts defines MERCURY_DOC_PAGES_ASSET and MERCURY_CHANGELOG_ASSET from bundledTexts in scripts/vendor/bundledAssets.ts, and vendorBundledAssets writes the files`)
  }
  const [, version = '', bullet = ''] = /^## (\S+)\n- (.+)$/m.exec(changelog.text) ?? []
  const notes = run(['run', '/update-notes'])
  check(`/update-notes in the built product prints ${version} from that file`, notes.code === 0 && version !== '' && notes.stdout.includes(`Version ${version}:`) && notes.stdout.includes(bullet), `getMercuryChangelog in src/commands/update-notes/changelog.ts reads MERCURY_CHANGELOG_ASSET through readBundledAsset; rc=${notes.code} ${notes.stderr.slice(0, 200)}`)
}

removeScratch(scratch)
console.log(failures === 0 ? '\n ✅ BUNDLED EXTENSIONS — GREEN' : `\n ❌ ${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
