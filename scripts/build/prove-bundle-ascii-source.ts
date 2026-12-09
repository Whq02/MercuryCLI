#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { BUNDLE_FILES } from './bundleEntries.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const OUT = resolve(ROOT, process.env.MERCURY_BUILD_OUTDIR ?? 'dist')
const ENTRY = resolve(OUT, BUNDLE_FILES.cli)
const FIX =
  'settledCliSource in scripts/build/cliChunks.ts writes every character past ASCII as an escape before build.ts lands a CLI file, and build.ts refuses a file that still holds one; Node keeps a file with one such character at two bytes a character in every process that loads it'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail} — ${FIX}`}`)
}

console.log('── the CLI bundle is ASCII text, and still says its characters ──')
if (!existsSync(ENTRY)) {
  console.log(`  [FAIL] ${ENTRY} is absent — run: bun run build.ts`)
  process.exit(1)
}

const files = readdirSync(OUT).filter(name => name === BUNDLE_FILES.cli || /^chunk-[0-9a-f]+\.mjs$/.test(name)).sort()
const wide = files.flatMap(name => {
  const bytes = readFileSync(resolve(OUT, name))
  const at = bytes.findIndex(byte => byte >= 0x80)
  return at === -1 ? [] : [`${name} at byte ${at}: …${bytes.subarray(Math.max(0, at - 40), at + 20).toString('utf8')}…`]
})
check(`each of the ${files.length} files the CLI is made of holds ASCII bytes alone`, files.length > 1 && wide.length === 0, wide.slice(0, 3).join('; ') || `${files.length} file(s) found`)

const help = spawnSync(nodeBinPath(), [ENTRY, '--help'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
check(
  'mercury --help still prints the dash of its first line, a character the bundle holds as an escape',
  help.status === 0 && /^mercury — an interactive session starts by default/m.test(help.stdout),
  `exit ${help.status}; it printed: ${help.stdout.split('\n').slice(0, 4).join(' / ')}`,
)

if (failures === 0) {
  console.log('✅ ASCII source proof passes')
  process.exit(0)
}
console.log(`❌ ASCII source proof FAILED (${failures})`)
process.exit(1)
