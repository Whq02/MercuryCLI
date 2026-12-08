#!/usr/bin/env bun
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { flagRegistryFiles, isFlagRegistryFile } from '../lib/flagRegistrySource.ts'

const ROOT = join(import.meta.dir, '..', '..')
const REGISTRY = flagRegistryFiles()[0]!

const JOIN_ALLOWLIST: Record<string, string> = {
  'src/platform/settings/projectConfig.ts': 'THE seam — the home names live here',
  'src/platform/git/worktree/delta.ts':
    'classifier vocabulary — MERCURY_EPHEMERAL_PREFIXES names the cache-clock debris path; a classifier row, never a write path',
  'src/platform/environment/envUtils.ts': 'THE config-home resolver + label derivation',
  'src/boot/entrypoints/preflight.ts':
    'pre-import compile-cache arm — mirrors the LAUNCHER config-home rungs with builtin-only imports before any src module can load; the seam is unreachable here by construction',
  'src/permissions/rules/filesystem.ts': 'guard vocabulary — DANGEROUS_DIRECTORIES + scope tuples NAME the home',
  'src/models/roads/proofHomeGuard.ts': 'guard vocabulary — the account home is the forbidden proof-write boundary, never a write destination or the configurable scratch home',
  'src/platform/verification/verificationState.ts': 'tree-digest exclusion names the project home',
  'src/integrations/skills/loadSkillsDir.ts': 'managed-policy dir joins; project paths ride the seam',
  'src/platform/config/derived.ts': 'managed-policy dir join + user-scope file names',
  'src/platform/update-channel/installLayout.ts':
    'the PowerShell entry text written to disk — resolves the config home when neither MERCURY_CONFIG_DIR nor MERCURY_HOME is set, mirroring the LAUNCHER rungs; no src module can load there',
}

const PROSE_ALLOWLIST: Record<string, string> = {
  'src/engine/system-prompt/defaultSystemPrompt.ts':
    'the .mercury parcel doctrine — operator-ruled instruction prose names the project-local working directory',
 'src/tools/enter-worktree/prompt.ts': 'truthful naming of the worktree store under the project-local home',
  'src/platform/update-channel/installLayout.ts': 'the stable shim BODY carries the full home chain (the D-1 runtime mirror)',
  [REGISTRY]: 'registry off:/summary prose names the sticky store truthfully (F9)',
}

const PROSE_CENSUS: Record<string, number> = {
  'src/screen/tips/tipRegistry.ts': 1,
  'src/integrations/skills/bundled/skillify.ts': 1,
  'src/platform/settings/settingsSchema.ts': 2,
}

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('============================================================')
console.log(' no-literal-homes — src joins ride the ONE seam')
console.log('============================================================')

const JOIN_RE = /['"]\.mercury[/'"]/
const PROSE_RE = /[`/]\.mercury[/'"`]/

const maskComments = (text: string): string => {
  const out: string[] = []
  let inBlock = false
  for (let line of text.split('\n')) {
    if (inBlock) {
      const end = line.indexOf('*/')
      if (end === -1) {
        out.push('')
        continue
      }
      line = ' '.repeat(end + 2) + line.slice(end + 2)
      inBlock = false
    }
    const t = line.trimStart()
    if (t.startsWith('//') || t.startsWith('*')) {
      out.push('')
      continue
    }
    if (t.startsWith('/*')) {
      const end = line.indexOf('*/', line.indexOf('/*') + 2)
      if (end === -1) {
        inBlock = true
        out.push('')
        continue
      }
      line = ' '.repeat(end + 2) + line.slice(end + 2)
    }
    out.push(line)
  }
  return out.join('\n')
}

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.tsx?$/.test(name)) out.push(full)
  }
  return out
}

const joinOffenders = new Map<string, number>()
const proseCounts = new Map<string, number>()
const joinLive = new Set<string>()
const proseLive = new Set<string>()
for (const full of walk(join(ROOT, 'src'))) {
  const rel = relative(ROOT, full).replaceAll('\\', '/')
  const proseHome = isFlagRegistryFile(rel) ? REGISTRY : rel
  for (const line of maskComments(readFileSync(full, 'utf8')).split('\n')) {
    if (JOIN_RE.test(line)) {
      joinLive.add(rel)
      if (!JOIN_ALLOWLIST[rel]) joinOffenders.set(rel, (joinOffenders.get(rel) ?? 0) + 1)
    }
    if (PROSE_RE.test(line)) {
      proseLive.add(proseHome)
      if (!PROSE_ALLOWLIST[proseHome] && !JOIN_ALLOWLIST[rel])
        proseCounts.set(rel, (proseCounts.get(rel) ?? 0) + 1)
    }
  }
}

check(
  `JOIN: zero unadjudicated quoted home joins in src (${joinOffenders.size} offender file(s))`,
  joinOffenders.size === 0,
  [...joinOffenders.entries()].slice(0, 8).map(([f, n]) => `${f}(${n})`).join(', '),
)
for (const [file, reason] of Object.entries(JOIN_ALLOWLIST)) {
  check(`JOIN allowlist row live: ${file}`, joinLive.has(file), `no literals remain — drop the row (${reason})`)
}

for (const [file, reason] of Object.entries(PROSE_ALLOWLIST)) {
  check(`PROSE allowlist row live: ${file}`, proseLive.has(file), `no literals remain — drop the row (${reason})`)
}
const expected = new Map(Object.entries(PROSE_CENSUS))
for (const [file, n] of proseCounts) {
  const want = expected.get(file)
  check(
    `PROSE census: ${file} = ${n}`,
    want === n,
    want === undefined ? 'NEW prose home literal — fix it or adjudicate' : `census says ${want} — update the row deliberately`,
  )
  expected.delete(file)
}
for (const [file, want] of expected) {
  check(`PROSE census row stale: ${file}`, false, `expected ${want}, found 0 — delete the row (site fixed?)`)
}
const total = [...proseCounts.values()].reduce((a, b) => a + b, 0)
console.log(`  PROSE worklist: ${total} literal line(s) across ${proseCounts.size} file(s) — the prose burn-down`)

console.log('════════════════════════════════════════════════════════════════════════════')
if (failures > 0) {
  console.error(`❌ ${failures} home-literal check(s) failed`)
  process.exit(1)
}
console.log('✅ HOME LITERALS LAW-BOUND (joins strict; prose censused)')
