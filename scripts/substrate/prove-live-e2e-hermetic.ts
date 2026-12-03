import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

const SCRIPTS = join(import.meta.dir, '..')
const HERMETIC = join(SCRIPTS, 'lib', 'hermetic.ts')
const BUILT_PRODUCT = join(SCRIPTS, 'lib', 'builtProduct.ts')
const HOME_DOORS = [HERMETIC, BUILT_PRODUCT]
const SRC = join(SCRIPTS, '..', 'src')
const IMPORTED = /\bimport\s+(?!type\s)(?:[\w*{}\s,]+?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
const NOT_PINNED = 'pins neither a config home nor scenario() — it would write the REAL operator home'

function importsAHomeDoor(file: string, body: string): boolean {
  const imported = [...body.matchAll(IMPORTED)].map(match => match[1] ?? match[2] ?? '').filter(specifier => specifier.startsWith('.')).map(specifier => resolve(dirname(file), specifier))
  if (imported.includes(HERMETIC)) return true
  return imported.includes(BUILT_PRODUCT) && !imported.some(path => path.startsWith(SRC + sep))
}

function isHermetic(file: string, body: string): boolean {
  return body.includes('MERCURY_HOME') || body.includes('MERCURY_CONFIG_DIR') || body.includes('renderScenarios') || importsAHomeDoor(file, body)
}

const planted = join(SCRIPTS, 'planted', 'live-planted.ts')
for (const door of HOME_DOORS) {
  const name = door.slice(SCRIPTS.length + 1)
  check(`self-test: a driver that imports ${name} counts as pinned`, isHermetic(planted, `import { x } from '../lib/${name.slice('lib/'.length)}'\n`))
}
const unpinned = isHermetic(planted, `import type { Drive } from '../lib/builtProduct.ts'\nconst note = '../lib/hermetic.ts'\nexport type { Drive }\n`)
check('self-test: a driver that only names a door or imports a type from it still fails', !unpinned, unpinned ? 'it was counted as pinned' : '')
const productInProcess = isHermetic(planted, `import { builtAuthLogin } from '../lib/builtProduct.ts'\nimport { setSwitch } from '../../src/integrations/extensions/install.ts'\n`)
check("self-test: a driver that imports lib/builtProduct.ts and also runs product code from src/ in its own process still fails", !productInProcess, productInProcess ? 'it was counted as pinned' : '')

const liveScripts: string[] = []
function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p)
    else if (/^live-.*\.ts$/.test(name)) liveScripts.push(p)
  }
}
walk(SCRIPTS)

check('live-E2E scripts discovered', liveScripts.length > 0, `${liveScripts.length} found`)
for (const p of liveScripts) {
  const hermetic = isHermetic(p, readFileSync(p, 'utf8'))
  check(`hermetic home: ${p.slice(SCRIPTS.length + 1)}`, hermetic, hermetic ? '' : NOT_PINNED)
}

console.log('')
if (failures > 0) {
  console.log(`❌ ${failures} LIVE-E2E HERMETICITY PROOF(S) FAILED`)
  process.exit(1)
}
console.log('✅ ALL LIVE-E2E SCRIPTS ARE HERMETIC')
