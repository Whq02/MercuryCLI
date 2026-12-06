#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, shellTargets } from '../lib/runnerLaunches.ts'
import { census } from '../gate/prove-suite-class-census.ts'

const ROOT = join(import.meta.dir, '..', '..')
const SCRIPTS = join(ROOT, 'scripts')

const EXCLUDED: Record<string, string> = {
  'scripts/gate/prove-dist-cache.sh': 'shell prover invoked explicitly by the gate suite runner (not a bun prove-*.ts)',
}
const RUNNER_MEMBERS: Record<string, string> = {
  'scripts/gate/prove-source-text-reads.ts': 'source-read fence runs after even a single-member or second-look gate',
  'scripts/gate/prove-source-patterns.ts': 'source-pattern fence runs after even a single-member or second-look gate',
  'scripts/gate/prove-unit-size.ts': 'unit-size fence runs after even a single-member or second-look gate',
  'scripts/updater/prove-release-bridge.ts': 'release bridge runs only when the network lane is selected',
}

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('============================================================')
console.log(' suite membership — no orphan provers')
console.log('============================================================')

const orphans: string[] = []
const staleExclusions: string[] = []
let total = 0
const runnerMembers = new Set<string>()
const memberEnrolled = new Set<string>()
const rowFile = (parent: string, raw: string): string | null => {
  const name = raw.trim().split(/\s+/)[0]!
  return name === '' || name.startsWith('#') ? null : name.startsWith('scripts/') ? name : `scripts/${parent}/${name}`
}
const parentOfList = (dir: string): string | null => {
  const runAll = join(SCRIPTS, dir, 'run-all.sh')
  const named = existsSync(runAll) ? /scripts\/([A-Za-z0-9_-]+)\/\$name/.exec(readFileSync(runAll, 'utf8'))?.[1] : undefined
  if (named !== undefined) return named
  const suffix = dir.endsWith('-drives') ? '-drives' : dir.endsWith('-boots') ? '-boots' : null
  return suffix === null ? null : dir.slice(0, -suffix.length)
}
for (const dir of readdirSync(SCRIPTS)) {
  const members = join(SCRIPTS, dir, 'members.txt')
  if (!existsSync(members)) continue
  const parent = parentOfList(dir)
  if (parent === null) continue
  for (const raw of readFileSync(members, 'utf8').split('\n')) {
    const rel = rowFile(parent, raw)
    if (rel !== null) memberEnrolled.add(rel)
  }
}
for (const dir of readdirSync(SCRIPTS)) {
  const suiteDir = join(SCRIPTS, dir)
  const runAll = join(suiteDir, 'run-all.sh')
  let provers: string[]
  try {
    provers = readdirSync(suiteDir).filter(f => /^prove-.*\.ts$/.test(f))
  } catch {
    continue
  }
  if (provers.length === 0) continue
  if (!existsSync(runAll)) {
    for (const p of provers) {
      const rel = `scripts/${dir}/${p}`
      if (EXCLUDED[rel]) continue
      orphans.push(`${rel} (no run-all.sh)`)
    }
    continue
  }
  let direct: Set<string> | undefined
  for (const p of provers) {
    total++
    const rel = `scripts/${dir}/${p}`
    if (EXCLUDED[rel]) continue
    if (memberEnrolled.has(rel)) continue
    if (Object.hasOwn(RUNNER_MEMBERS, rel)) {
      direct ??= shellTargets(ROOT, runAll)
      if (direct.has(join(suiteDir, p))) {
        runnerMembers.add(rel)
        continue
      }
    }
    orphans.push(`${rel} — add ${p} to the owning suite's members.txt`)
  }
}
for (const rel of Object.keys(EXCLUDED)) {
  if (!existsSync(join(ROOT, rel))) staleExclusions.push(rel)
}

console.log(`  swept ${total} provers across the suite dirs`)
check('zero orphan provers (run in a suite or registered excluded)', orphans.length === 0, orphans.slice(0, 8).join(', '))
check('exclusion registry rows all point at existing files', staleExclusions.length === 0, staleExclusions.join(', '))
const staleRunnerMembers = Object.keys(RUNNER_MEMBERS).filter(rel => !runnerMembers.has(rel))
check(
  `at most four named proofs join by a runner's own line (${runnerMembers.size} found)`,
  runnerMembers.size <= 4 && staleRunnerMembers.length === 0,
  staleRunnerMembers.length > 0
    ? `${staleRunnerMembers.map(rel => `${rel} (${RUNNER_MEMBERS[rel]})`).join(' · ')} — restore its runner invocation or remove the exception once the proof is enrolled or gone`
    : `move the extra proof to its owning suite's members.txt`,
)

const RELEASE_COUNTED: Record<string, string> = {
  'scripts/ui/prove-declared-keys-unshadowed.ts': 'the closed roster of key hosts over src/components, src/screens and src/commands: a fold that lands an unrostered host turns it red',
  'scripts/ui/prove-exit-reachability.ts': 'the closed census of every way out over the same trees',
}
const RELEASE_CLASSES = new Set(['pure', 'cpu', 'exclusive'])
const classOf = (dir: string): string => /^# gate-class:\s*(\S+)/m.exec(readFileSync(join(SCRIPTS, dir, 'run-all.sh'), 'utf8'))?.[1] ?? 'undeclared'
const listedBy = new Map<string, string[]>()
for (const dir of readdirSync(SCRIPTS)) {
  const members = join(SCRIPTS, dir, 'members.txt')
  const runAll = join(SCRIPTS, dir, 'run-all.sh')
  if (!existsSync(members) || !existsSync(runAll)) continue
  const parent = /scripts\/([A-Za-z0-9_-]+)\/\$name/.exec(readFileSync(runAll, 'utf8'))?.[1]
  if (parent === undefined) continue
  for (const raw of readFileSync(members, 'utf8').split('\n')) {
    const rel = rowFile(parent, raw)
    if (rel === null) continue
    listedBy.set(rel, [...(listedBy.get(rel) ?? []), dir])
  }
}
const deferredOnly = Object.keys(RELEASE_COUNTED).filter(rel => !(listedBy.get(rel) ?? []).some(dir => RELEASE_CLASSES.has(classOf(dir))))
const missingCounted = Object.keys(RELEASE_COUNTED).filter(rel => !existsSync(join(ROOT, rel)))
check(
  'every source census the release verdict must count is named by a release-class member list (a pty suite is deferred to the drives verdict)',
  deferredOnly.length === 0,
  deferredOnly.map(rel => `${rel} — ${(listedBy.get(rel) ?? []).map(dir => `${dir} (${classOf(dir)})`).join(', ') || 'the pty complement only'}: ${RELEASE_COUNTED[rel]}`).join(' · '),
)
check('the release-counted census rows all point at existing files', missingCounted.length === 0, missingCounted.join(', '))

const DRIVE_ONLY_ESTATES: Record<string, string> = {
  ui: 'the source renders, censuses and in-process pins ride the release verdict in the ui-pure shards; the pty complement and its pty siblings hold the terminal drives and the bundle boots',
  interaction: 'the grammar censuses and chord pins ride the release verdict in interaction-pure; the pty complement holds the terminal drives',
}
const classCensus = census(ROOT)
const driven = new Set(classCensus.suites.flatMap(s => s.drivers))
const NAMES_THE_FLAG_ONLY: Record<string, string> = {}
const bootsBundle = (rel: string): boolean => !(rel in NAMES_THE_FLAG_ONLY) && readFileSync(join(ROOT, rel), 'utf8').split('\n').some(l => !/^\s*(?:\/\/|\*|\/\*)/.test(l) && /--dist\b/.test(l))
const estateOf = (rel: string): string | undefined => Object.keys(DRIVE_ONLY_ESTATES).find(e => rel.startsWith(`scripts/${e}/prove-`))
const pureInPty: string[] = []
const heavyInRelease: string[] = []
for (const s of classCensus.suites) {
  for (const rel of s.executed) {
    if (estateOf(rel) === undefined) continue
    const heavy = driven.has(rel) ? 'drives a terminal' : bootsBundle(rel) ? 'boots the bundle' : null
    if (s.cls === 'pty' && heavy === null) pureInPty.push(`${rel} (${s.suite})`)
    if (RELEASE_CLASSES.has(s.cls) && heavy !== null) heavyInRelease.push(`${rel} (${s.suite}: ${heavy})`)
  }
}
const missingEstates = Object.keys(DRIVE_ONLY_ESTATES).filter(e => !existsSync(join(SCRIPTS, e, 'run-all.sh')))
const unterminated = readdirSync(SCRIPTS)
  .filter(dir => existsSync(join(SCRIPTS, dir, 'members.txt')))
  .filter(dir => !/(^|\n)$/.test(readFileSync(join(SCRIPTS, dir, 'members.txt'), 'utf8')))
  .map(dir => `scripts/${dir}/members.txt`)
check(
  `no pure proof of a drive-only estate sits in a pty suite — a pty suite is deferred to the drives verdict, so a source render, a census or an in-process pin there never runs on a gate (${pureInPty.length} found; a proof is pure when no file it executes opens a terminal and its source carries no --dist bundle boot)`,
  pureInPty.length === 0,
  pureInPty.join('\n      '),
)
check('no terminal drive or bundle boot sits in a release-class shard of a drive-only estate', heavyInRelease.length === 0, heavyInRelease.join(' · '))
check('the drive-only estate rows all point at existing suites', missingEstates.length === 0, missingEstates.join(', '))
const missingNamers = Object.keys(NAMES_THE_FLAG_ONLY).filter(rel => !existsSync(join(ROOT, rel)))
check('the rows of proofs that name the bundle flag without booting the product all point at existing files', missingNamers.length === 0, missingNamers.join(', '))
check('every member list ends with a newline (a complement runner cats the sibling lists in sequence: a last row without one glues to the next list and both names escape their lists)', unterminated.length === 0, unterminated.join(', '))
const ranBy = new Map<string, string[]>()
for (const s of classCensus.suites) for (const rel of s.executed) ranBy.set(rel, [...(ranBy.get(rel) ?? []), s.suite])
const twice = [...ranBy].filter(([, suites]) => suites.length > 1).map(([rel, suites]) => `${rel} runs in ${suites.join(' and ')}`)
check(
  `one suite for one member: no file is run by two suites (${twice.length} found)`,
  twice.length === 0,
  `${twice.join(' · ')} — keep each in one suite: take its line out of the other suite's run-all.sh, or its name out of the other suite's members.txt`,
)

const vacuous: string[] = []
for (const dir of readdirSync(SCRIPTS)) {
  const runAll = join(SCRIPTS, dir, 'run-all.sh')
  if (!existsSync(runAll)) continue
  if (!readFileSync(runAll, 'utf8').includes('prove-*.ts')) continue
  let n = 0
  try {
    const entries = readdirSync(join(SCRIPTS, dir))
    n = entries.filter(f => /^(prove|repro)-.*\.ts$/.test(f)).length
    for (const e of entries) {
      try {
        n += readdirSync(join(SCRIPTS, dir, e)).filter(f => /^(prove|repro)-.*\.ts$/.test(f)).length
      } catch {
      }
    }
  } catch {
  }
  if (n === 0) vacuous.push(`scripts/${dir}`)
}
check('no glob-driven suite is proof-empty (vacuous green)', vacuous.length === 0, vacuous.join(', '))

const BUDGET = 'scripts/gate/test-budget.tsv'
const SEED = 'scripts/gate/duration-seed.tsv'
const seeded = new Map<string, number>()
for (const line of readFileSync(join(ROOT, SEED), 'utf8').split('\n')) {
  const m = /^([\w-]+)\t(\d+)$/.exec(line)
  if (m) seeded.set(m[1]!, Number(m[2]))
}
const counted = new Map<string, number>()
for (const dir of readdirSync(SCRIPTS)) {
  const runAll = join(SCRIPTS, dir, 'run-all.sh')
  if (!existsSync(runAll) || !/^# gate-class:/m.test(readFileSync(runAll, 'utf8'))) continue
  const list = join(SCRIPTS, dir, 'members.txt')
  counted.set(dir, existsSync(list) ? readFileSync(list, 'utf8').split('\n').filter(l => l.trim() !== '' && !l.trim().startsWith('#')).length : 1)
}
const budget = new Map<string, { members: number; seconds: number }>()
const [budgetHead, ...budgetRows] = readFileSync(join(ROOT, BUDGET), 'utf8').trimEnd().split('\n')
const totalRow = /^total\t(\d+)\t(\d+)$/.exec(budgetRows.at(-1) ?? '')
const unreadRows = budgetHead === 'suite\tmembers\tseconds'
  ? (totalRow ? budgetRows.slice(0, -1) : budgetRows).filter(row => {
      const m = /^([\w-]+)\t(\d+)\t(\d+)$/.exec(row)
      if (!m || budget.has(m[1]!)) return true
      budget.set(m[1]!, { members: Number(m[2]), seconds: Number(m[3]) })
      return false
    })
  : [`the first line is not "suite<TAB>members<TAB>seconds"`]
check(`${BUDGET} reads as a header, one row a suite and a last row named total: a name, its members and its seconds as whole numbers`, unreadRows.length === 0, unreadRows.join(' · '))
const suitesNamed = [...new Set([...counted.keys(), ...budget.keys()])].sort()
const memberDrift = suitesNamed.filter(s => (counted.get(s) ?? 0) !== (budget.get(s)?.members ?? 0)).map(s => `${s}: ${counted.has(s) ? `members.txt holds ${counted.get(s)}` : 'no such suite'}, its row ${budget.has(s) ? `says ${budget.get(s)!.members}` : 'is missing'}`)
check(
  `every suite's members are the count its row in ${BUDGET} holds (${memberDrift.length} differ)`,
  memberDrift.length === 0,
  `${memberDrift.join(' · ')} — set the row in ${BUDGET} to the members.txt count in the commit that changes the list; a removed suite takes its row out`,
)
const secondsOver = [...counted.keys()].sort().filter(s => (seeded.get(s) ?? 0) > (budget.get(s)?.seconds ?? 0)).map(s => `${s}: ${seeded.get(s)} s in ${SEED}, its row allows ${budget.get(s)?.seconds ?? 0} s`)
const secondsSlack = [...counted.keys()].filter(s => budget.has(s) && (seeded.get(s) ?? 0) < budget.get(s)!.seconds).length
check(
  `no suite's seconds in ${SEED} rise above its row in ${BUDGET} (${secondsOver.length} do)`,
  secondsOver.length === 0,
  `${secondsOver.join(' · ')} — make the suite faster; its row's seconds rise only when another row's fall by as much in the same commit, since the total row never rises`,
)
const budgetTotal = [...budget.values()].reduce((t, r) => ({ members: t.members + r.members, seconds: t.seconds + r.seconds }), { members: 0, seconds: 0 })
const held = totalRow ? { members: Number(totalRow[1]), seconds: Number(totalRow[2]) } : undefined
check(
  `the rows of ${BUDGET} sum to its total row, which may only fall (${budgetTotal.members} members · ${budgetTotal.seconds} s)`,
  held !== undefined && held.members === budgetTotal.members && held.seconds === budgetTotal.seconds,
  held === undefined
    ? `${BUDGET} ends without a total row — add "total<TAB>${budgetTotal.members}<TAB>${budgetTotal.seconds}" as its last row`
    : budgetTotal.members > held.members || budgetTotal.seconds > held.seconds
      ? `the rows sum to ${budgetTotal.members} members · ${budgetTotal.seconds} s and the total row holds ${held.members} · ${held.seconds} — the total never rises: for a member added, cut one in the same commit or put its checks into a member that already runs; for seconds added, make a suite faster (scripts/gate/test-inventory.ts lists what each member costs in a reading)`
      : `the rows sum to ${budgetTotal.members} members · ${budgetTotal.seconds} s and the total row holds ${held.members} · ${held.seconds} — lower the total row to the sum in this commit`,
)
console.log(`  ${BUDGET}: ${budgetTotal.members} members · ${budgetTotal.seconds} s over ${budget.size} suites${secondsSlack > 0 ? ` · ${secondsSlack} rows above their seed seconds (lower them to the seed)` : ''}`)
console.log('════════════════════════════════════════════════════════════════════════════')
if (failures > 0) {
  console.error(`❌ ${failures} membership check(s) failed`)
  process.exit(1)
}
console.log('✅ EVERY PROVER RUNS IN ITS SUITE')
