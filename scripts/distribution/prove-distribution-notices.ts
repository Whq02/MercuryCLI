#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BUNDLED_PACKAGES_FILE, licenceFileOf, licenceTextOf, normalizeLicenceText, readBundledPackages, type BundledPackage } from './bundledPackages.ts'
import { INLINED_CODE, PACKAGE_LICENCES, SOURCE_LICENCES, sourceAttributionLines } from './sourceAttributions.ts'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = resolve(ROOT, process.env.MERCURY_BUILD_OUTDIR ?? 'dist')
let failures = 0
const noticesFailHint = `change THIRD_PARTY_NOTICES.md at the repository root through scripts/distribution/generate-third-party-notices.ts, after bun run build.ts has written the module list of its bundles to dist/${BUNDLED_PACKAGES_FILE}, so it matches the bundles, package.json, the vendor lock receipts and vendor/grammars.lock.json; the packager checks read scripts/release/package.mjs`
function check(label: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : `${detail ? ` — ${detail}` : ''} — ${noticesFailHint}`}`)
  if (!ok) failures++
}

console.log('signature notices — third-party inventory coverage')

const noticesPath = join(ROOT, 'THIRD_PARTY_NOTICES.md')
check('THIRD_PARTY_NOTICES.md exists', existsSync(noticesPath))
const notices = readFileSync(noticesPath, 'utf8')

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>
  patchedDependencies?: Record<string, string>
}
let bundled: BundledPackage[] = []
try {
  bundled = readBundledPackages(OUT).packages
} catch (error) {
  check(`the build wrote the module list of its bundles to dist/${BUNDLED_PACKAGES_FILE}`, false, error instanceof Error ? error.message : String(error))
}
const bundledKeys = new Set(bundled.map(p => `${p.name}@${p.version}`))

const section = notices.split('## Vendored tool payloads')[0]
const listed = new Set([...section.matchAll(/^- \*\*(.+?)\*\* (\S+)/gm)].map(m => `${m[1]}@${m[2]}`))
const missing = [...bundledKeys].filter(key => !listed.has(key))
const extra = [...listed].filter(key => !bundledKeys.has(key))
check(`the notices list every package with a module in a shipped bundle (${bundledKeys.size}, from dist/${BUNDLED_PACKAGES_FILE})`, bundledKeys.size > 0 && missing.length === 0, missing.join(', '))
check('the notices list no package that no bundle carries', extra.length === 0, extra.join(', '))

const unlicensed = bundled.filter(p => licenceTextOf(ROOT, p) === null)
check('every bundled package has its own licence file or a hand entry in PACKAGE_LICENCES', unlicensed.length === 0, `${unlicensed.map(p => `${p.name}@${p.version} (${p.dir})`).join(', ')}; build.ts refuses to build these`)
const textUnder = new Map<string, string>()
{
  let carriers: string[] = []
  let fenced: string[] | null = null
  for (const line of (notices.split('## Bundled runtime package licences')[1] ?? '').split('\n')) {
    if (fenced !== null) {
      if (line !== '```') fenced.push(line)
      else {
        for (const key of carriers) textUnder.set(key, fenced.join('\n'))
        carriers = []
        fenced = null
      }
    } else if (line === '```text') {
      fenced = []
    } else if (line.startsWith('### ')) {
      const single = /^### (\S+) (\S+) — /.exec(line)
      carriers = single !== null ? [`${single[1]}@${single[2]}`] : []
    } else {
      const listed = /^- \*\*(.+?)\*\* (\S+) /.exec(line)
      if (listed !== null) carriers.push(`${listed[1]}@${listed[2]}`)
    }
  }
}
const untold = bundled.filter(p => {
  const licence = licenceTextOf(ROOT, p)
  return licence !== null && textUnder.get(`${p.name}@${p.version}`) !== normalizeLicenceText(licence.text)
})
check(`each bundled package is named over its own licence text, read from its licence file or its hand entry (${bundled.length})`, untold.length === 0, untold.map(p => `${p.name}@${p.version}`).join(', '))
const staleHands = PACKAGE_LICENCES.filter(entry => {
  const p = bundled.find(b => b.name === entry.name && b.version === entry.version)
  return p === undefined || licenceFileOf(ROOT, p) !== null
})
check(`every hand entry names a bundled package that publishes no licence file (${PACKAGE_LICENCES.length})`, staleHands.length === 0, `${staleHands.map(entry => `${entry.name}@${entry.version}`).join(', ')}; drop these from PACKAGE_LICENCES in scripts/distribution/sourceAttributions.ts`)

const patches = Object.entries(pkg.patchedDependencies ?? {})
const unsaid = patches.filter(([target, file]) => {
  const at = target.lastIndexOf('@')
  const line = section.split('\n').find(l => l.startsWith(`- **${target.slice(0, at)}** ${target.slice(at + 1)} `)) ?? ''
  if (!existsSync(join(ROOT, file)) || !line.includes(`modified from the published package by \`${file}\``)) return true
  const changed = [...readFileSync(join(ROOT, file), 'utf8').matchAll(/^\+\+\+ b\/(.+)$/gm)].map(m => m[1]!)
  return changed.length === 0 || changed.some(name => !line.includes(`\`${name}\``))
})
check(`every package the manifest patches says so on its own line, naming the patch file and each file it changes (${patches.length})`, unsaid.length === 0, unsaid.map(([target, file]) => `${target} by ${file}`).join(', '))
const lock = readFileSync(join(ROOT, 'bun.lock'), 'utf8')
const adrift = patches.filter(([target, file]) => {
  const at = target.lastIndexOf('@')
  return pkg.dependencies?.[target.slice(0, at)] !== target.slice(at + 1) || !lock.includes(`"${target}": "${file}"`)
})
check('each patch is for the version the manifest pins, and the lockfile names the same file', adrift.length === 0, adrift.map(([target, file]) => `${target} by ${file}`).join(', '))
const strays = patches.flatMap(([, file]) =>
  existsSync(join(ROOT, file))
    ? [...readFileSync(join(ROOT, file), 'utf8').matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].filter(m => m[1] !== m[2] || /(^|\/)\.bun-tag-/.test(m[2]!)).map(m => `${file}: ${m[1]}`)
    : [],
)
check('each patch changes files of its own package and holds no marker of the installer’s', strays.length === 0, strays.join(', '))

for (const vendor of ['ripgrep', 'debugpy', 'pyright', 'js-debug', 'TypeScript compiler', 'tree-sitter', 'tree-sitter-wasms', 'Node.js runtime', 'native library', 'voice capture', 'on-device transcriber', 'shell engine pack', 'bash pack', 'Whisper speech models']) {
  check(`vendor payload named: ${vendor}`, notices.includes(vendor))
}
{
  const glPath = join(ROOT, 'vendor', 'grammars.lock.json')
  if (existsSync(glPath)) {
    const gl = JSON.parse(readFileSync(glPath, 'utf8')) as {
      grammars?: Array<{ wasm: string; upstream?: { package?: string } }>
    }
    for (const g of gl.grammars ?? []) {
      const pkg = g.upstream?.package ?? ''
      check(`grammar upstream named: ${pkg || g.wasm}`, pkg !== '' && notices.includes(pkg))
    }
  }
}
{
  const attributions = sourceAttributionLines()
  const composed = attributions.join('\n')
  check('Ink attribution recorded: the notices carry the source attributions as scripts/distribution/sourceAttributions.ts composes them', /Ink.*project.*MIT|vadimdemedes\/ink/s.test(composed) && notices.includes(composed), 'regenerate, or change sourceAttributionLines in scripts/distribution/sourceAttributions.ts')
  for (const licence of SOURCE_LICENCES) {
    const line = attributions.find(l => l.startsWith('- ') && l.includes(`**${licence.project}**`)) ?? ''
    const lacking = licence.copyright.filter(c => !line.includes(c))
    check(`the ${licence.project} attribution carries each copyright line of its ${licence.file} at ${licence.version}, letter for letter`, lacking.length === 0, `lacking: ${lacking.join(' | ')}; change sourceAttributionLines in scripts/distribution/sourceAttributions.ts`)
    check(`the ${licence.project} licence text, its permission notice, is composed under Source attributions letter for letter`, licence.copyright.every(c => licence.text.split('\n').includes(c)) && composed.includes(licence.text), 'change sourceAttributionLines in scripts/distribution/sourceAttributions.ts')
  }
}
for (const code of INLINED_CODE) {
  const carrier = join(ROOT, 'node_modules', code.carrier, code.file)
  check(`${code.carrier}'s ${code.file} still carries ${code.project}'s code under its own credit, ${code.mark}`, existsSync(carrier) && readFileSync(carrier, 'utf8').includes(code.mark), `the package no longer carries it: drop ${code.project} from INLINED_CODE in scripts/distribution/sourceAttributions.ts`)
  check(`${code.carrier} is a bundled package, so ${code.project}'s code ships in the bundle`, bundled.some(p => p.name === code.carrier))
  const line = section.split('\n').find(l => l.startsWith(`- **${code.carrier}** `)) ?? ''
  check(`the notices name ${code.project} (${code.licence}, ${code.copyright}) on ${code.carrier}'s line and carry its licence text`, line.includes(`**${code.project}**`) && line.includes(code.copyright) && notices.includes(code.text))
}
check('bundled-skills section present', notices.includes('src/integrations/skills/bundled'))

if (failures > 0) {
  console.log(`\nsignature notices: RED (${failures})`)
  process.exit(1)
}
console.log('\nsignature notices: green')
