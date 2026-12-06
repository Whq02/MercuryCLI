#!/usr/bin/env bun

import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isInside } from '../lib/platformPath.ts'

const REPO = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
const LEDGER_CLI = join(REPO, 'scripts/gate/ledger.ts')
const BUN = process.execPath
const SCRATCH = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'keel-ledger-')))
const OUTBOX = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'keel-ledger-out-')))

const LEDGER_FAIL_HINT =
  'change scripts/gate/ledger.ts (the record, check and carry commands, findVerdict, carryVerdict, rowFromVerdict, computeCodeTree, the exclusion lists and RELEASE_STAMPS); which rows answer for a whole tree is answersWholeTree in scripts/gate/wholeVerdict.mjs, read by findVerdict, readLedgerRows in scripts/release/verifyReceiptBind.mjs and ledgerGreenTrees in scripts/verify/fast.ts; what a mend reaches is planReading in scripts/verify/planReading.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const shown = cond ? detail : [detail, LEDGER_FAIL_HINT].filter(Boolean).join(' | ')
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown ? ` — ${shown}` : ''}`)
}
function section(title: string): void {
  console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
}

function write(rel: string, body: string): void {
  const full = join(SCRATCH, rel)
  if (!isInside(full, SCRATCH)) throw new Error(`refused write outside scratch: ${full}`)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, body)
}
function sh(cmd: string, args: string[]): { code: number; out: string } {
  const r = spawnSync(cmd, args, { cwd: SCRATCH, encoding: 'utf8' })
  return { code: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}
function g(...args: string[]): string {
  return execFileSync('git', args, { cwd: SCRATCH, encoding: 'utf8' }).trim()
}
function ledger(...args: string[]): { code: number; out: string } {
  return sh(BUN, ['run', LEDGER_CLI, ...args])
}
function commitAll(message: string): string {
  g('add', '-A')
  g('-c', 'user.email=keel@proof', '-c', 'user.name=keel', 'commit', '-q', '-m', message)
  return g('rev-parse', 'HEAD')
}

const OBSERVED_NODE = process.version.replace(/^v/, '')
const OBSERVED_BUN = (globalThis as { Bun?: { version?: string } }).Bun?.version ?? '0.0.0'

g('init', '-q', '-b', 'main')
write('.node-version', `${OBSERVED_NODE}\n`)
write('bun.lock', '{"lockfileVersion":1}\n')
write(
  '.github/workflows/gate.yml',
  `name: gate\njobs:\n  x:\n    steps:\n      - run: curl -fsSL https://bun.sh/install | bash -s "bun-v${OBSERVED_BUN}"\n`,
)
write('src/a.ts', 'export const a = 1\n')
write('scripts/gate/gate-ledger.jsonl', '')
const base = commitAll('base')

function verdictFile(commit: string, over: Record<string, unknown> = {}): string {
  const body = {
    ok: true,
    pass: ['alpha', 'beta'],
    fail: [],
    ranAt: '2026-07-27T00:00:00Z',
    headSha: commit,
    dirty: false,
    treeSha: g('rev-parse', `${commit}^{tree}`),
    durations: { alpha: 12, beta: 7 },
    ...over,
  }
  const path = join(OUTBOX, 'verdict.json')
  writeFileSync(path, JSON.stringify(body))
  return path
}

section('§1–§2 — a recorded verdict verifies its commit, and the row is eligibility-neutral')
const treeBefore = ledger('code-tree').out.trim()
{
  const rec = ledger('record', '--kind', 'hosted', '--run-id', '900001', '--verdict', verdictFile(base))
  check('the green verdict records', rec.code === 0, rec.out.trim())

  const beforeCommit = ledger('check', '--kind', 'hosted')
  check('the tree is verified with the row still uncommitted', beforeCommit.code === 0, beforeCommit.out.trim())

  commitAll('gate: record the hosted verdict')
  const treeAfter = ledger('code-tree').out.trim()
  check(
    'committing the verdict row leaves codeTree unchanged',
    treeAfter === treeBefore && treeBefore.length === 64,
    `${treeBefore.slice(0, 12)} → ${treeAfter.slice(0, 12)}`,
  )

  const afterCommit = ledger('check', '--kind', 'hosted', '--require-toolchain')
  check(
    'the verdict-carrying commit is itself eligible',
    afterCommit.code === 0,
    afterCommit.out.trim(),
  )
}

section('§3 — a one-line source change invalidates eligibility')
{
  write('src/a.ts', 'export const a = 2\n')
  commitAll('src: one line')
  const res = ledger('check', '--kind', 'hosted')
  check('a changed source line is unverified', res.code === 1, res.out.trim())
  write('src/a.ts', 'export const a = 1\n')
  commitAll('src: revert')
  check('reverting restores eligibility', ledger('check', '--kind', 'hosted').code === 0)
}

section('§4 — a lockfile-only change invalidates eligibility')
{
  write('bun.lock', '{"lockfileVersion":1,"packages":{"x":"1.0.0"}}\n')
  commitAll('deps: bump')
  const res = ledger('check', '--kind', 'hosted')
  check('a lockfile-only change is unverified', res.code === 1, res.out.trim())
  write('bun.lock', '{"lockfileVersion":1}\n')
  commitAll('deps: revert')
  check('reverting the lockfile restores eligibility', ledger('check', '--kind', 'hosted').code === 0)
}

section('§5 — a verdict that is not green can never be recorded')
{
  const head = g('rev-parse', 'HEAD')
  for (const [label, over] of [
    ['a red shard', { ok: false, fail: ['alpha'] }],
    ['a missing shard', { ok: false, missing: ['gamma'] }],
    ['a duplicated shard', { ok: false, duplicated: ['alpha'] }],
  ] as const) {
    const r = ledger('record', '--kind', 'hosted', '--run-id', '900002', '--verdict', verdictFile(head, over))
    check(`${label} is refused`, r.code === 2, r.out.trim().split('\n')[0] ?? '')
  }
}

section('§6 — a verdict that cannot be bound to a commit is refused')
{
  const head = g('rev-parse', 'HEAD')
  const dirty = ledger('record', '--kind', 'local', '--verdict', verdictFile(head, { dirty: true }))
  check('a dirty-tree verdict is refused', dirty.code === 2, dirty.out.trim().split('\n')[0] ?? '')

  const wrongTree = ledger(
    'record',
    '--kind',
    'local',
    '--verdict',
    verdictFile(head, { treeSha: '0'.repeat(40) }),
  )
  check(
    'a verdict whose content tree is not the commit tree is refused',
    wrongTree.code === 2,
    wrongTree.out.trim().split('\n')[0] ?? '',
  )

  const noHead = ledger('record', '--kind', 'local', '--verdict', verdictFile(head, { headSha: null }))
  check('a verdict with no resolvable commit is refused', noHead.code === 2)
}

section('§7 — a hosted query refuses a verdict that ran off the pinned toolchain')
{
  const ledgerPath = join(SCRATCH, 'scripts/gate/gate-ledger.jsonl')
  const rows = readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean)
  const original = rows[0]!
  const wrong = JSON.parse(original) as Record<string, unknown>
  wrong.toolchain = { node: 'v18.0.0', bun: '0.0.1' }
  wrong.runId = '900003'
  writeFileSync(ledgerPath, `${JSON.stringify(wrong)}\n`)
  commitAll('gate: verdict row from an unpinned toolchain')

  const strict = ledger('check', '--kind', 'hosted', '--require-toolchain')
  check('the off-toolchain verdict is not eligible', strict.code === 1, strict.out.trim())
  const loose = ledger('check', '--kind', 'hosted')
  check('the same row still matches without the toolchain requirement', loose.code === 0)

  writeFileSync(ledgerPath, `${original}\n`)
  commitAll('gate: restore the pinned verdict row')
  check('the pinned row is eligible again', ledger('check', '--kind', 'hosted', '--require-toolchain').code === 0)
}

section('§8 — a malformed ledger row is an error, never a silent "unverified"')
{
  const ledgerPath = join(SCRATCH, 'scripts/gate/gate-ledger.jsonl')
  const good = readFileSync(ledgerPath, 'utf8')
  appendFileSync(ledgerPath, '{ this is not json\n')
  const res = ledger('check', '--kind', 'hosted')
  check(
    'a corrupt row exits with the error code, not the unverified code',
    res.code === 2,
    `exit=${res.code} :: ${res.out.trim().split('\n')[0] ?? ''}`,
  )
  writeFileSync(ledgerPath, good)
}

section('§9 — the codeTree exclusions are the ledger and the release pages, nothing else')
{
  const mod = await import('./ledger.ts')
  check(
    'CODE_TREE_EXCLUDED === [LEDGER_PATH]',
    mod.CODE_TREE_EXCLUDED.length === 1 && mod.CODE_TREE_EXCLUDED[0] === mod.LEDGER_PATH,
    `[${mod.CODE_TREE_EXCLUDED.join(', ')}]`,
  )
  check(
    "CODE_TREE_EXCLUDED_PREFIXES === ['docs/releases/'] (a release page is written after the verdict it reports; no archive ships it)",
    mod.CODE_TREE_EXCLUDED_PREFIXES.length === 1 && mod.CODE_TREE_EXCLUDED_PREFIXES[0] === 'docs/releases/',
    `[${mod.CODE_TREE_EXCLUDED_PREFIXES.join(', ')}]`,
  )
  check('the schema is 3, and at HEAD the trees of schemas 1, 2 and 3 differ (the release pages, then the release stamps)',
    mod.LEDGER_SCHEMA === 3 && new Set(([1, 2, 3] as const).map(schema => mod.computeCodeTree('HEAD', schema))).size === 3)
  check(
    'the ledger lives at a committed, non-ignored path',
    spawnSync('git', ['check-ignore', '-q', mod.LEDGER_PATH], { cwd: REPO }).status !== 0,
    mod.LEDGER_PATH,
  )
}

section('§10 — a drives-scope verdict reports and never verifies; a release-scope verdict is the tag\'s')
{
  const ledgerPath = join(SCRATCH, 'scripts/gate/gate-ledger.jsonl')
  const lastRow = (): Record<string, unknown> => {
    const rows = readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean)
    return JSON.parse(rows[rows.length - 1]!) as Record<string, unknown>
  }
  write('src/a.ts', 'export const a = 3\n')
  const head = commitAll('src: a tree no release verdict has covered')
  check('the new tree starts unverified', ledger('check', '--kind', 'hosted').code === 1)

  const drives = (): string =>
    verdictFile(head, {
      scope: 'drives',
      pass: ['ui', 'journey'],
      fail: [],
      deferred: { release: ['alpha', 'beta'] },
      durations: { ui: 900, journey: 2000 },
    })
  const asHosted = ledger('record', '--kind', 'hosted', '--run-id', '900010', '--verdict', drives())
  check(
    'a drives-scope verdict is refused as the release verdict (--kind hosted)',
    asHosted.code === 2 && asHosted.out.includes('hosted-drives'),
    asHosted.out.trim().split('\n')[0] ?? '',
  )
  const relAsDrives = ledger(
    'record', '--kind', 'hosted-drives', '--run-id', '900011', '--verdict',
    verdictFile(head, { scope: 'release', deferred: { drives: ['ui', 'journey'] } }),
  )
  check('--kind hosted-drives refuses a release-scope verdict', relAsDrives.code === 2, relAsDrives.out.trim().split('\n')[0] ?? '')
  const bogus = ledger('record', '--kind', 'bogus', '--run-id', '900012', '--verdict', drives())
  check('an unknown --kind is refused', bogus.code === 2, bogus.out.trim().split('\n')[0] ?? '')

  const rec = ledger('record', '--kind', 'hosted-drives', '--run-id', '900013', '--verdict', drives())
  check('a drives-scope verdict records as hosted-drives', rec.code === 0 && rec.out.includes('(drives scope)'), rec.out.trim())
  const drow = lastRow()
  check(
    'the row carries kind hosted-drives, scope drives, the deferred release set',
    drow.kind === 'hosted-drives' && drow.scope === 'drives' && JSON.stringify(drow.deferred) === JSON.stringify({ release: ['alpha', 'beta'] }),
    JSON.stringify({ kind: drow.kind, scope: drow.scope, deferred: drow.deferred }),
  )
  commitAll('gate: record the drives verdict')
  check('the tree stays unverified for --kind hosted', ledger('check', '--kind', 'hosted').code === 1)
  check('…and for any kind', ledger('check').code === 1)
  const byName = ledger('check', '--kind', 'hosted-drives')
  check('an advisory kind never verifies, even asked for by name', byName.code === 1 && byName.out.includes('advisory'), byName.out.trim())

  const rel = ledger(
    'record', '--kind', 'hosted', '--run-id', '900014', '--verdict',
    verdictFile(head, { scope: 'release', deferred: { drives: ['ui', 'journey'] } }),
  )
  check(
    'a release-scope verdict records as hosted with its deferred drives named',
    rel.code === 0 && rel.out.includes('(release scope)') && rel.out.includes('deferred 2 to drives'),
    rel.out.trim(),
  )
  const rrow = lastRow()
  check(
    'the row carries scope release + deferred.drives',
    rrow.kind === 'hosted' && rrow.scope === 'release' && JSON.stringify(rrow.deferred) === JSON.stringify({ drives: ['ui', 'journey'] }),
  )
  commitAll('gate: record the release verdict')
  check('the release verdict verifies the tree (--kind hosted --require-toolchain)', ledger('check', '--kind', 'hosted', '--require-toolchain').code === 0)

  const bind = (await import('../release/verifyReceiptBind.mjs')) as { readLedgerRows: (t: string) => Array<{ kind: string }> }
  const kept = bind.readLedgerRows(readFileSync(ledgerPath, 'utf8'))
  check(
    'the release bind reads only verifying rows — the advisory row is dropped',
    kept.length > 0 && kept.every(r => r.kind !== 'hosted-drives') && kept.some(r => r.kind === 'hosted'),
    kept.map(r => r.kind).join(','),
  )
  const mod = await import('./ledger.ts')
  check(
    'ADVISORY_KINDS is exactly [hosted-drives] and isAdvisoryKind agrees',
    mod.ADVISORY_KINDS.length === 1 && mod.ADVISORY_KINDS[0] === 'hosted-drives' && mod.isAdvisoryKind('hosted-drives') && !mod.isAdvisoryKind('hosted'),
  )
}

section('§11 — a verdict on the fold carries across the release commit, a restamp and the docs commit; nothing else in their files does')
{
  const notice = (version: string): string =>
    `# Third-party notices\n\nGenerated from package.json and bun.lock for Mercury ${version}. Regenerate after any dependency change.\n\n## Bundled runtime packages\n`
  const docsIndex = (sentence: string): string =>
    `# Docs\n\n- Releases: [releases/README.md](releases/README.md) lists the release pages,\n  each naming what was added and fixed. ${sentence}\n  \`/update-notes\` shows the running release's notes.\n`
  const pkg = (version: string, semver = '7.7.2'): string =>
    `{\n  "name": "mercury",\n  "version": "${version}",\n  "dependencies": {\n    "semver": "${semver}"\n  }\n}\n`
  const anthropic = (asOf: string, version = '2.1.336'): string =>
    `export const ANTHROPIC_CLIENT_CONTRACT_VERSION = '${version}'\nexport const ANTHROPIC_CLIENT_CONTRACT_AS_OF = '${asOf}'\n`
  const nous = (asOf: string): string =>
    `export const NOUS_CLIENT_CONTRACT_RELEASE = '0.23.6'\nexport const NOUS_CLIENT_CONTRACT_AS_OF = '${asOf}'\n`
  const antigravity = (asOf: string, os = 'darwin'): string =>
    `export const ANTIGRAVITY_CLIENT_CONTRACT_VERSION = '2.38.0'\nexport const ANTIGRAVITY_CLIENT_CONTRACT_AS_OF = '${asOf}'\nexport const ANTIGRAVITY_CLIENT_OS = '${os}'\n`
  const stamp = (asOf: string): void => {
    write('src/models/sign-in/oauth/oauth.ts', anthropic(asOf))
    write('src/models/roads/nous/nousClientContract.ts', nous(asOf))
    write('src/models/roads/gemini/antigravityClientContract.ts', antigravity(asOf))
  }

  write('package.json', pkg('1.1.3'))
  write('THIRD_PARTY_NOTICES.md', notice('1.1.3'))
  write('docs/README.md', docsIndex('[1.1.3](releases/1.1.3.md)\n  is the newest tag; [1.1.4](releases/1.1.4.md) is queued.'))
  write('docs/releases/1.1.4.md', '# 1.1.4 — queued\n')
  stamp('2026-12-04')
  const fold = commitAll('the last fold')
  const rec = ledger('record', '--kind', 'hosted', '--run-id', '900020', '--verdict', verdictFile(fold))
  check('the fold\'s hosted verdict records', rec.code === 0, rec.out.trim())
  commitAll('gate: record the fold\'s verdict')
  const foldTree = ledger('code-tree', '--rev', fold).out.trim()

  write('package.json', pkg('1.1.4'))
  write('THIRD_PARTY_NOTICES.md', notice('1.1.4'))
  write('docs/README.md', docsIndex('[1.1.3](releases/1.1.3.md)\n  is the newest tag; [1.1.4](releases/1.1.4.md) is ready for\n  the tag; [1.1.5](releases/1.1.5.md) is queued.'))
  write('docs/releases/1.1.4.md', '# 1.1.4 — ready for the tag\n')
  write('docs/releases/1.1.5.md', '# 1.1.5 — queued\n')
  stamp('2026-12-06')
  commitAll('release 1.1.4')
  const release = ledger('check', '--kind', 'hosted', '--require-toolchain')
  check('the release commit is verified by the fold\'s hosted verdict', release.code === 0, release.out.trim())
  check('the release commit\'s code tree is the fold\'s', ledger('code-tree').out.trim() === foldTree, foldTree.slice(0, 12))

  stamp('2026-12-07')
  commitAll('restamp the three client-contract clocks')
  const restamp = ledger('check', '--kind', 'hosted', '--require-toolchain')
  check('a restamp on a later tag day is verified by the same verdict', restamp.code === 0, restamp.out.trim())

  write('docs/README.md', docsIndex('[1.1.4](releases/1.1.4.md)\n  is the newest tag; [1.1.5](releases/1.1.5.md) is queued.'))
  write('docs/releases/1.1.4.md', '# 1.1.4 — published 2026-12-07\n')
  commitAll('the 1.1.4 page in its published form')
  const docs = ledger('check', '--kind', 'hosted', '--require-toolchain')
  check('the docs commit after the tag is verified by the same verdict', docs.code === 0, docs.out.trim())

  for (const [label, rel, changed, restored] of [
    ['a client-contract version that moved', 'src/models/sign-in/oauth/oauth.ts', anthropic('2026-12-07', '2.1.337'), anthropic('2026-12-07')],
    ['a dependency in package.json', 'package.json', pkg('1.1.4', '7.7.3'), pkg('1.1.4')],
    ['a code line beside a stamp', 'src/models/roads/gemini/antigravityClientContract.ts', antigravity('2026-12-07', 'linux'), antigravity('2026-12-07')],
    ['other prose in docs/README.md', 'docs/README.md', `${docsIndex('[1.1.4](releases/1.1.4.md)\n  is the newest tag; [1.1.5](releases/1.1.5.md) is queued.')}- Guides: one more line.\n`, docsIndex('[1.1.4](releases/1.1.4.md)\n  is the newest tag; [1.1.5](releases/1.1.5.md) is queued.')],
    ['other prose in THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md', `${notice('1.1.4')}\n- semver 7.7.2 (ISC)\n`, notice('1.1.4')],
  ] as const) {
    write(rel, changed)
    commitAll(label)
    const moved = ledger('check', '--kind', 'hosted')
    check(`${label} is unverified`, moved.code === 1, moved.out.trim())
    write(rel, restored)
    commitAll(`${label}: revert`)
  }
  check('every control reverted, the tree is verified again', ledger('check', '--kind', 'hosted', '--require-toolchain').code === 0)
}


section('§12 — a whole-tree verdict carries across a mend only to what the planner says the mend reaches; a suites row answers for nothing else')
{
  const ledgerPath = join(SCRATCH, 'scripts/gate/gate-ledger.jsonl')
  const runner = (watch: string): string => `#!/usr/bin/env bash\n# gate-class: pure\n# gate-watch: ${watch}\nfor f in "$(dirname "$0")"/prove-*.ts; do bun run "$f"; done\n`
  const reason = (out: string): string => out.trim().replace(/ · codeTree \w+$/, '')
  const owes = (out: string, ...suites: string[]): boolean => /read on this tree: (.+)$/.exec(reason(out))?.[1] === suites.join(' ')
  const whole = (commit: string, runId: string, ...extra: string[]): void => {
    ledger('record', '--kind', 'hosted', '--verdict', verdictFile(commit, { scope: 'release', pass: ['alpha', 'beta', 'gamma', 'heavy', 'identity'].filter(suite => existsSync(join(SCRATCH, 'scripts', suite))) }), '--run-id', runId, ...extra)
    commitAll(`§12 row ${runId}`)
  }
  const suitesRow = (commit: string, pass: string[], runId: string, ...extra: string[]): void => {
    ledger('record', '--kind', 'hosted', '--verdict', verdictFile(commit, { scope: 'suites', pass }), '--run-id', runId, ...extra)
    commitAll(`§12 row ${runId}`)
  }
  const carryWith = (env: Record<string, string>): ReturnType<typeof spawnSync> & { stdout: string; stderr: string } =>
    spawnSync(BUN, ['run', LEDGER_CLI, 'carry'], { cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, ...env } }) as ReturnType<typeof spawnSync> & { stdout: string; stderr: string }
  const docsReadme = (sentence: string, extra = ''): string =>
    `# Docs\n\n- Releases: [releases/README.md](releases/README.md) lists the release pages,\n  each naming what was added and fixed. ${sentence}\n  \`/update-notes\` shows the running release's notes.\n${extra}`
  const notices = (version: string, extra = ''): string =>
    `# Third-party notices\n\nGenerated from package.json and bun.lock for Mercury ${version}. Regenerate after any dependency change.\n\n## Bundled runtime packages\n${extra}`
  const packedSentence = '[1.1.4](releases/1.1.4.md)\n  is the newest tag; [1.1.5](releases/1.1.5.md) is queued.'
  const pkgJson = (version: string, semver: string): string =>
    `{\n  "name": "mercury",\n  "version": "${version}",\n  "dependencies": {\n    "semver": "${semver}"\n  }\n}\n`
  const buildTs = (plus = ''): string =>
    `import { readFileSync } from 'node:fs'\nconst { x } = await import('./scripts/kit/build-helper.ts')\nexport const build = x${plus}\nexport const named = readFileSync('scripts/kit/named.json', 'utf8')\n`
  const entries = ['src/crew/board/implementation.ts', 'src/boot/entrypoints/shellParentGuard.ts', 'src/boot/entrypoints/tensorfoldAdapter.ts', 'src/boot/entrypoints/cli.tsx', 'src/platform/update-channel/verifyArtifactStandalone.ts']
  const oauth = (asOf: string, version: string): string =>
    `export const ANTHROPIC_CLIENT_CONTRACT_VERSION = '${version}'\nexport const ANTHROPIC_CLIENT_CONTRACT_AS_OF = '${asOf}'\n`

  write('scripts/alpha/run-all.sh', runner('scripts/kit/alpha/**'))
  write('scripts/alpha/prove-a.ts', "import { helper } from '../kit/shared/helper.ts'\nconsole.log(helper)\n")
  write('scripts/beta/run-all.sh', runner('scripts/kit/beta/** docs/README.md docs/zz-replay-page.md THIRD_PARTY_NOTICES.md src/models/** package.json build.ts scripts/kit/build-helper.ts scripts/kit/named.json native/**'))
  write('scripts/beta/prove-b.ts', 'console.log(2)\n')
  write('scripts/gamma/run-all.sh', runner('scripts/kit/gamma/**'))
  write('scripts/gamma/prove-g.ts', 'console.log(3)\n')
  write('scripts/heavy/run-all.sh', runner('scripts/kit/heavy/**'))
  write('scripts/heavy/prove-h.ts', 'console.log(5)\n')
  write('scripts/kit/alpha/one.ts', 'export const one = 1\n')
  write('scripts/kit/beta/two.ts', 'export const two = 2\n')
  write('scripts/kit/shared/helper.ts', 'export const helper = 1\n')
  write('build.ts', buildTs())
  write('scripts/kit/build-helper.ts', 'export const x = 1\n')
  write('scripts/kit/named.json', '{"named":1}\n')
  write('docs/zz-replay-page.md', '# a page the packer takes\n')
  for (const entry of entries) write(entry, 'export {}\n')
  write('native/addon/lib.rs', 'fn main() {}\n')
  write('scripts/gate/duration-seed.tsv', 'alpha\t10\nbeta\t20\ngamma\t30\nheavy\t900\nidentity\t5\n')
  const fold = commitAll('§12 fold')
  whole(fold, '1201')

  write('scripts/kit/alpha/one.ts', 'export const one = 11\n')
  const mend = commitAll('§12 a mend in alpha')
  const owed = ledger('carry')
  check('a mend one suite watches does not carry until that suite is read on the new tree, and the refusal names that suite alone', owed.code === 1 && owes(owed.out, 'alpha'), owed.out.trim())
  suitesRow(mend, ['alpha'], '1202')
  const carried = ledger('carry')
  check("with alpha read on the new tree the fold's verdict carries, and the answer names the run that read it", carried.code === 0 && carried.out.includes('alpha (1202)'), carried.out.trim())

  check('the exact check never takes a suites row for the whole tree', ledger('check', '--kind', 'hosted').code === 1)
  const bind = (await import('../release/verifyReceiptBind.mjs')) as { readLedgerRows: (t: string) => Array<{ runId?: string | null }> }
  const bound = bind.readLedgerRows(readFileSync(ledgerPath, 'utf8'))
  check('the release bind never takes a suites row', bound.some(r => r.runId === '1201') && !bound.some(r => r.runId === '1202'), bound.map(r => r.runId).join(','))
  const fast = spawnSync(BUN, ['run', join(REPO, 'scripts/verify/fast.ts'), '--plan'], { cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, MERCURY_SLICE_ROOT: SCRATCH, MERCURY_SLICE_NO_CI: '1' } })
  const anchored = /base: last full-green tree \(gate ledger \(hosted\)\) ([0-9a-f]{12})/.exec(fast.stdout ?? '')?.[1]
  check(
    'the slice planner never anchors on a suites row',
    fast.status === 0 && anchored === g('rev-parse', `${fold}^{tree}`).slice(0, 12),
    `${(fast.stdout ?? '').split('\n').find(line => line.includes('base:'))?.trim() ?? 'no base line'}${fast.stderr ? ` · ${fast.stderr.trim().split('\n')[0]}` : ''}`,
  )

  write('scripts/kit/shared/helper.ts', 'export const helper = 2\n')
  const helper = commitAll('§12 a mend in a helper no watch line names')
  const edge = ledger('carry')
  check('a moved helper that a member imports and no watch line names owes the suite whose member imports it', edge.code === 1 && owes(edge.out, 'alpha'), edge.out.trim())
  suitesRow(helper, ['alpha'], '1203')

  write('THIRD_PARTY_NOTICES.md', notices('1.1.5'))
  commitAll('§12 a restamp')
  const restamp = ledger('carry')
  check('a restamp moves nothing: the verdict carries with the suites already read', restamp.code === 0 && restamp.out.includes('alpha (1203)'), restamp.out.trim())
  write('THIRD_PARTY_NOTICES.md', notices('1.1.5', '\n- semver 7.7.2 (ISC)\n'))
  commitAll('§12 a change beside the stamp')
  const beside = ledger('carry')
  check('a change in a stamped file beyond its stamp moves the file and owes the suite that watches it', beside.code === 1 && owes(beside.out, 'alpha', 'beta'), beside.out.trim())

  let productRun = 1250
  for (const [path, changed, restored] of [
    ['build.ts', buildTs(' + 1'), buildTs()],
    ['scripts/kit/build-helper.ts', 'export const x = 2\n', 'export const x = 1\n'],
    ['scripts/kit/named.json', '{"named":2}\n', '{"named":1}\n'],
    ['docs/README.md', docsReadme(packedSentence, '- Guides: one more line.\n'), docsReadme(packedSentence)],
    ['native/addon/lib.rs', 'fn main() { }\n', 'fn main() {}\n'],
    ['package.json', pkgJson('1.1.5', '7.7.3'), pkgJson('1.1.5', '7.7.2')],
    ['src/models/sign-in/oauth/oauth.ts', oauth('2026-12-07', '2.1.337'), oauth('2026-12-07', '2.1.336')],
  ] as const) {
    write(path, changed)
    const at = commitAll(`§12 a mend in ${path}`)
    suitesRow(at, ['alpha', 'beta'], String(productRun++))
    const product = carryWith({ MERCURY_SLICE_HUB_CEILING: '1000' })
    check(
      `a mend in ${path}, which the bundle or its packs are built from, never carries, whatever the planner settings in the environment, and the refusal names it`,
      product.status === 1 && product.stdout.includes(path),
      `${product.status} ${product.stdout.trim()}`,
    )
    write(path, restored)
    commitAll(`§12 ${path}: revert`)
  }
  g('rm', '-q', 'docs/zz-replay-page.md')
  const pageGone = commitAll('§12 a packed page is deleted')
  suitesRow(pageGone, ['alpha', 'beta'], String(productRun++))
  const deletedPage = carryWith({})
  check('a packed page deleted never carries, though the tip no longer holds it, and the refusal names it', deletedPage.status === 1 && deletedPage.stdout.includes('docs/zz-replay-page.md'), `${deletedPage.status} ${deletedPage.stdout.trim()}`)
  write('docs/zz-replay-page.md', '# a page the packer takes\n')
  commitAll('§12 the page is back')

  write('scripts/identity/run-all.sh', runner('scripts/kit/identity/** scripts/kit/beta/** scripts/kit/shared/** scripts/kit/data.json scripts/kit/lazy.ts scripts/lib/**'))
  write('scripts/identity/prove-i.ts', 'console.log(4)\n')
  const joined = commitAll('§12 a whole-tree ratchet joins')
  whole(joined, '1210')
  write('scripts/kit/alpha/one.ts', 'export const one = 12\n')
  const third = commitAll('§12 a mend after the ratchet joined')
  suitesRow(third, ['alpha'], '1211')
  const ratchet = ledger('carry')
  check('a whole-tree ratchet is owed by every mend, though no moved file is its own', ratchet.code === 1 && owes(ratchet.out, 'identity'), ratchet.out.trim())
  const listed = spawnSync(BUN, ['run', LEDGER_CLI, 'carry', '--owed'], { cwd: SCRATCH, encoding: 'utf8' })
  check('carry --owed prints the owed suites alone on stdout, for the dispatch to read', listed.status === 1 && listed.stdout.trim() === 'identity' && listed.stderr.includes('not carried'), `${listed.status} ${JSON.stringify(listed.stdout)} ${listed.stderr.trim()}`)
  suitesRow(third, ['identity'], '1212')
  const both = ledger('carry')
  check('with the ratchet read too the verdict carries', both.code === 0 && both.out.includes('alpha (1211)') && both.out.includes('identity (1212)'), both.out.trim())
  const tuned = carryWith({ MERCURY_SLICE_HUB_CEILING: '1', MERCURY_SLICE_RATIO: '0.0001' })
  check('the planner settings in the environment are not the carry\'s: with a slice ratio no plan meets the verdict still carries', tuned.status === 0, `${tuned.status} ${tuned.stdout.trim()}`)

  write('scripts/kit/alpha/one.ts', 'export const one = 13\n')
  const fourth = commitAll('§12 a mend read off the pinned toolchain')
  suitesRow(fourth, ['alpha', 'identity'], '1220', '--toolchain', 'v0.0.1/0.0.1')
  const offPin = ledger('carry')
  check('a suites row run off the pinned toolchain reads nothing for the carry', offPin.code === 1 && owes(offPin.out, 'alpha', 'identity'), offPin.out.trim())
  whole(fourth, '1221', '--toolchain', 'v0.0.1/0.0.1')
  const offBase = ledger('carry')
  check('a whole-tree verdict run off the pinned toolchain is never the base of a carry', offBase.code === 1 && reason(offBase.out).includes('(run 1210)'), offBase.out.trim())

  g('mv', 'scripts/kit/beta/two.ts', 'scripts/kit/alpha/two.ts')
  const moved = commitAll('§12 a file moves from beta to alpha')
  const renamed = ledger('carry')
  check('a renamed file owes the suites of both its paths', renamed.code === 1 && owes(renamed.out, 'alpha', 'beta', 'identity'), renamed.out.trim())

  suitesRow(moved, ['alpha', 'identity'], '1230')
  const betaRunner = runner('scripts/kit/beta/** docs/README.md docs/zz-replay-page.md THIRD_PARTY_NOTICES.md src/models/** package.json build.ts scripts/kit/build-helper.ts scripts/kit/named.json native/**')
  write('scripts/beta/run-all.sh', runner('docs/README.md docs/zz-replay-page.md THIRD_PARTY_NOTICES.md src/models/** package.json build.ts scripts/kit/build-helper.ts scripts/kit/named.json native/**'))
  const narrowed = ledger('carry')
  check('a watch line narrowed on disk and not committed refuses the carry, which names the path, for the plan reads the disk', narrowed.code === 1 && reason(narrowed.out).includes('scripts/beta/run-all.sh'), narrowed.out.trim())
  write('scripts/beta/run-all.sh', betaRunner)

  write('scripts/kit/unwatched.ts', 'export const z = 0\n')
  commitAll('§12 a file no suite watches')
  const unclaimed = ledger('carry')
  check('a moved file no suite watches sends the whole tree to be read, and the refusal names it', unclaimed.code === 1 && unclaimed.out.includes('scripts/kit/unwatched.ts'), unclaimed.out.trim())

  write('scripts/kit/lazy.ts', 'export const lazy = 1\n')
  write('scripts/gamma/prove-g.ts', "async function late(): Promise<number> {\n  return (await import('../kit/lazy.ts')).lazy\n}\nconsole.log(await late())\n")
  const lazied = commitAll('§12 a member of gamma imports a helper inside a function')
  whole(lazied, '1233')
  write('scripts/kit/lazy.ts', 'export const lazy = 2\n')
  const late = commitAll('§12 a mend in that helper')
  suitesRow(late, ['identity'], '1234')
  const lazy = ledger('carry')
  check("a helper that a member imports only inside a function owes that member's suite", lazy.code === 1 && owes(lazy.out, 'gamma'), lazy.out.trim())

  write('scripts/kit/data.json', '{"n":1}\n')
  write('src/reads-data.ts', "import data from '../scripts/kit/data.json'\nexport const n = data.n\n")
  write('scripts/gamma/prove-g.ts', "import { n } from '../../src/reads-data.ts'\nconsole.log(n)\n")
  const deepened = commitAll('§12 a member of gamma reaches a data file only through src')
  whole(deepened, '1235')
  write('scripts/kit/data.json', '{"n":2}\n')
  const through = commitAll('§12 a mend in that data file')
  suitesRow(through, ['identity'], '1236')
  const deep = ledger('carry')
  check("a file outside src that src code imports owes the suite whose member reaches it through src, though the plan's map stops at src's first file", deep.code === 1 && owes(deep.out, 'gamma'), deep.out.trim())

  const entry = 'src/platform/update-channel/verifyArtifactStandalone.ts'
  g('rm', '-q', entry)
  const entryless = commitAll('§12 a bundle entry build.ts hands the bundler is gone')
  whole(entryless, '1238')
  write('scripts/kit/alpha/one.ts', 'export const one = 14\n')
  const afterEntry = commitAll('§12 a mend while that entry is gone')
  suitesRow(afterEntry, ['alpha', 'identity'], '1239')
  const lost = ledger('carry')
  check('a bundle entry that resolves to no file refuses the carry, and the refusal names it', lost.code === 1 && reason(lost.out).includes(entry), lost.out.trim())
  write(entry, 'export {}\n')
  commitAll('§12 the entry is back')

  write('scripts/alpha/prove-a.ts', "import { helper } from '../lib/bridge.ts'\nconsole.log(helper)\n")
  mkdirSync(join(SCRATCH, 'scripts/lib'), { recursive: true })
  symlinkSync('bridge-target.ts', join(SCRATCH, 'scripts/lib/bridge.ts'))
  const bridged = commitAll('§12 a member reaches the helper through a file the reader cannot read')
  whole(bridged, '1240')
  write('scripts/kit/shared/helper.ts', 'export const helper = 3\n')
  const hidden = commitAll('§12 a mend in the helper behind it')
  suitesRow(hidden, ['identity'], '1241')
  const unread = ledger('carry')
  check('a file the watch reader cannot read, on the road from a member to a moved helper, refuses the carry and names the file', unread.code === 1 && reason(unread.out).includes('scripts/lib/bridge.ts'), unread.out.trim())
}

section('§13 — check --exact-tree answers only for the tree the verdict read, but for the ledger file')
{
  write('scripts/kit/exact.txt', 'read whole\n')
  const read = commitAll('§13 a tree read whole')
  ledger('record', '--kind', 'hosted', '--verdict', verdictFile(read, { scope: 'release' }), '--run-id', '1301')
  commitAll('§13 its row')
  const rowOnly = ledger('check', '--kind', 'hosted', '--exact-tree')
  check('a tree that differs from the one the verdict read by the ledger file alone is its exact tree', rowOnly.code === 0, rowOnly.out.trim())
  const notices = readFileSync(join(SCRATCH, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  write('THIRD_PARTY_NOTICES.md', notices.replace(/for Mercury \d+\.\d+\.\d+/, 'for Mercury 9.9.9'))
  commitAll('§13 a restamp')
  const byCodeTree = ledger('check', '--kind', 'hosted')
  const exact = ledger('check', '--kind', 'hosted', '--exact-tree')
  check('a restamp is still the code tree the verdict read, and is not its exact tree: the refusal names the stamped file', byCodeTree.code === 0 && exact.code === 1 && exact.out.includes('THIRD_PARTY_NOTICES.md'), `${byCodeTree.code} ${exact.code} ${exact.out.trim()}`)
}

console.log(
  `\n${failures === 0 ? '✅' : '❌'} prove-gate-ledger — ${failures === 0 ? 'all checks pass' : `${failures} check(s) failed`}`,
)
process.exit(failures === 0 ? 0 : 1)
