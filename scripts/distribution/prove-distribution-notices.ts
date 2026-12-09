#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { INLINED_CODE, SOURCE_LICENCES, sourceAttributionLines } from './sourceAttributions.ts'

const ROOT = join(import.meta.dir, '..', '..')
let failures = 0
const noticesFailHint = 'change THIRD_PARTY_NOTICES.md at the repository root through scripts/distribution/generate-third-party-notices.ts so it matches package.json, bun.lock and vendor/grammars.lock.json; the packager checks read scripts/release/package.mjs'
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
const deps = new Set(Object.keys(pkg.dependencies ?? {}))

const listed = new Map<string, string>()
const section = notices.split('## Vendored tool payloads')[0]
for (const m of section.matchAll(/^- \*\*(.+?)\*\* (\S+)/gm)) listed.set(m[1], m[2])

const missing = [...deps].filter(d => !listed.has(d))
const extra = [...listed.keys()].filter(d => !deps.has(d))
check(`every runtime dependency listed (${deps.size})`, missing.length === 0, missing.join(', '))
check('no stale packages listed', extra.length === 0, extra.join(', '))

const versionDrift: string[] = []
for (const [name, version] of listed) {
  const p = join(ROOT, 'node_modules', name, 'package.json')
  if (!existsSync(p)) continue
  const installed = (JSON.parse(readFileSync(p, 'utf8')) as { version?: string }).version
  if (installed && installed !== version) versionDrift.push(`${name}: listed ${version}, installed ${installed}`)
}
check('no version drift vs installed metadata', versionDrift.length === 0, versionDrift.slice(0, 5).join('; '))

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
  check(`${code.carrier} is a bundled runtime package, so ${code.project}'s code ships in the bundle`, listed.has(code.carrier))
  const line = section.split('\n').find(l => l.startsWith(`- **${code.carrier}** `)) ?? ''
  check(`the notices name ${code.project} (${code.licence}, ${code.copyright}) on ${code.carrier}'s line and carry its licence text`, line.includes(`**${code.project}**`) && line.includes(code.copyright) && notices.includes(code.text))
}
check('bundled-skills section present', notices.includes('src/integrations/skills/bundled'))

if (failures > 0) {
  console.log(`\nsignature notices: RED (${failures})`)
  process.exit(1)
}
console.log('\nsignature notices: green')
