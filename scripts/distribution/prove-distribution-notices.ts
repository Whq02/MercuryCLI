#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { NATIVE_LAUNCHERS } from '../release/payloadContract.mjs'
import { RUST_STD, rustBuiltFiles, rustStdTexts, rustStdUnrecorded } from '../vendor/rustStd.ts'
import { BUNDLED_PACKAGES_FILE, licenceFileOf, licenceTextOf, normalizeLicenceText, noticeFilesOf, readBundledPackages, type BundledPackage } from './bundledPackages.ts'
import { INLINED_CODE, PACKAGE_LICENCES, SOURCE_LICENCES, sourceAttributionLines } from './sourceAttributions.ts'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = resolve(ROOT, process.env.MERCURY_BUILD_OUTDIR ?? 'dist')
let failures = 0
const noticesFailHint = `change THIRD_PARTY_NOTICES.md at the repository root through scripts/distribution/generate-third-party-notices.ts, after bun run build.ts has written the module list of its bundles to dist/${BUNDLED_PACKAGES_FILE}, so it matches the bundles, package.json, the vendor lock receipts and vendor/grammars.lock.json; the packager checks read scripts/release/package.mjs`
function check(label: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : `${detail ? ` — ${detail}` : ''} — ${noticesFailHint}`}`)
  if (!ok) failures++
}

function sectionOf(text: string, heading: string): string {
  const found: string[] = []
  let fenced = false
  let inside = false
  for (const line of text.split('\n')) {
    if (!fenced && line.startsWith('## ')) {
      if (inside) break
      inside = line.startsWith(heading)
    }
    if (fenced) fenced = line !== '```'
    else if (line === '```text') fenced = true
    if (inside) found.push(line)
  }
  return found.join('\n')
}

function fencedOf(section: string): Array<{ headings: string[]; text: string }> {
  const found: Array<{ headings: string[]; text: string }> = []
  let headings: string[] = []
  let fenced: string[] | null = null
  for (const line of section.split('\n')) {
    if (fenced !== null) {
      if (line !== '```') fenced.push(line)
      else {
        found.push({ headings, text: fenced.join('\n') })
        headings = []
        fenced = null
      }
    } else if (line === '```text') {
      fenced = []
    } else if (line.startsWith('### ')) {
      headings.push(line.slice(4))
    }
  }
  return found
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
  const vendored = sectionOf(notices, '## Vendored tool payloads')
  const lineOf = (name: string): string => vendored.split('\n').find(line => line.startsWith(`- **${name}** `)) ?? ''
  const downloads = readdirSync(OUT)
    .filter(name => name.endsWith('.mjs'))
    .flatMap(name => [...readFileSync(join(OUT, name), 'utf8').matchAll(/https:\/\/github\.com\/ggml-org\/llama\.cpp\/releases\/download\/(b\d+)\/([\w.+-]+)/g)].map(m => ({ build: m[1]!, file: m[2]! })))
  const builds = [...new Set(downloads.map(download => download.build))].sort()
  const llama = lineOf('llama.cpp')
  const unnamedBuilds = builds.filter(build => !llama.startsWith(`- **llama.cpp** ${build} `))
  check(`the notices name each llama.cpp release the built bundles download, at its build, with its licence (${builds.join(', ') || 'none found in dist/*.mjs'})`, builds.length > 0 && unnamedBuilds.length === 0 && llama.includes('MIT') && llama.includes('https://github.com/ggml-org/llama.cpp'), llama === '' ? 'no llama.cpp line under the vendored payloads' : unnamedBuilds.join(', '))
  const cuda = [...new Set(downloads.filter(download => download.file.startsWith('cudart-')).map(download => /cuda-([\d.]+)/.exec(download.file)?.[1] ?? download.file))].sort()
  const nvidia = lineOf('NVIDIA CUDA runtime')
  const unnamedCuda = cuda.filter(version => !nvidia.includes(version))
  check(`the notices name NVIDIA's CUDA runtime, which the CUDA builds download beside llama.cpp, with whose licence it is and where its terms are, for each CUDA version (${cuda.join(', ') || 'none downloaded'})`, cuda.length === 0 || (nvidia.includes('NVIDIA Corporation') && nvidia.includes('https://docs.nvidia.com/cuda/eula/') && unnamedCuda.length === 0), nvidia === '' ? 'no NVIDIA CUDA runtime line under the vendored payloads' : unnamedCuda.join(', '))
  const adapters = JSON.parse(readFileSync(join(ROOT, 'vendor', 'dap-adapters.lock.json'), 'utf8')) as Record<string, { title: string; version: string; license: string; repository: string }>
  for (const pin of Object.values(adapters)) {
    const line = lineOf(pin.title)
    check(`the notices name ${pin.title} ${pin.version}, which a debug session downloads, with its licence, as vendor/dap-adapters.lock.json pins it`, line.startsWith(`- **${pin.title}** ${pin.version} `) && line.includes(pin.license) && line.includes(pin.repository), line === '' ? `no ${pin.title} line under the vendored payloads` : line.slice(0, 160))
  }
}
{
  const section = sectionOf(notices, `## ${RUST_STD.name}`)
  const texts = fencedOf(section).map(({ text }) => text)
  const untold = rustStdTexts(ROOT).filter(({ text }) => !texts.includes(normalizeLicenceText(text)))
  check(`the notices name the ${RUST_STD.name} (${RUST_STD.license}) over both its licence texts, letter for letter as ${RUST_STD.licenseDir} holds them`, section.includes(`- **${RUST_STD.name}** `) && section.includes(RUST_STD.license) && untold.length === 0, section === '' ? `no ## ${RUST_STD.name} section` : `lacking ${untold.map(({ file }) => file).join(', ')}`)
  const launchers = [...new Set(Object.values(NATIVE_LAUNCHERS) as string[])].sort()
  const unnamedLaunchers = launchers.filter(file => !section.includes(`\`${file}\``))
  check(`the ${RUST_STD.name} section names each archive's launcher, which cargo builds (${launchers.join(', ')})`, unnamedLaunchers.length === 0, unnamedLaunchers.join(', '))
  const built = rustBuiltFiles(OUT)
  const payloadOf = (path: string): string => (path.startsWith('vendor/') ? `dist/vendor/${path.split('/')[1]}/` : `dist/${path}`)
  const payloads = [...new Set(built.map(payloadOf))]
  const unnamedPayloads = payloads.filter(payload => !section.includes(`\`${payload}\``))
  check(`the ${RUST_STD.name} section names every payload with a file built from Rust (${built.length} files in ${payloads.join(', ') || 'no payload of this build'})`, unnamedPayloads.length === 0, unnamedPayloads.map(payload => `${payload}: ${built.filter(path => payloadOf(path) === payload).join(', ')}`).join('; '))
  const inventories = [...new Set(built.map(path => dirname(path)))].filter(dir => existsSync(join(OUT, dir, 'NOTICES.json')))
  const unrecorded = inventories.flatMap(dir => {
    const why = rustStdUnrecorded(ROOT, join(OUT, dir), (JSON.parse(readFileSync(join(OUT, dir, 'NOTICES.json'), 'utf8')) as { crates?: Array<{ name: string; version: string; license: string; licenseFiles?: string[] }> }).crates)
    return why === null ? [] : [`dist/${dir}: ${why}`]
  })
  check(`each NOTICES.json beside a file built from Rust names the ${RUST_STD.name} beside its crates, with both licence texts under licenses/ (${inventories.map(dir => `dist/${dir}`).join(', ') || 'none in this build'})`, unrecorded.length === 0, `${unrecorded.join('; ')}; rebuild that pack (bun run scripts/vendor/build-native.ts, or scripts/vendor/build-brush.ts for the shell engine), then bun run build.ts`)
}
{
  const preserved = new Map(fencedOf(sectionOf(notices, '## Preserved NOTICE files')).flatMap(({ headings, text }) => headings.map(heading => {
    const head = /^(\S+) (\S+) — (\S+)$/.exec(heading)
    return [head === null ? heading : `${head[1]}@${head[2]} ${head[3]}`, text] as [string, string]
  })))
  const held = new Map(bundled.flatMap(p => noticeFilesOf(ROOT, p).map(({ file, text }) => [`${p.name}@${p.version} ${file}`, normalizeLicenceText(text)] as [string, string])))
  const unpreserved = [...held].filter(([key, text]) => preserved.get(key) !== text).map(([key]) => key)
  const foreign = [...preserved.keys()].filter(key => !held.has(key))
  check(`the Preserved NOTICE files section reproduces exactly the NOTICE files the bundled packages hold, verbatim (${held.size})`, unpreserved.length === 0 && foreign.length === 0, [...unpreserved.map(key => `not reproduced: ${key}`), ...foreign.map(key => `no bundled package holds: ${key}`)].join(', '))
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
