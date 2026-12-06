#!/usr/bin/env bun

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import type { SliceAnchor } from '../verify/sliceCore.ts'
import { ADVISORY_KINDS as ADVISORY, answersWholeTree } from './wholeVerdict.mjs'

export { answersWholeTree }

export const LEDGER_PATH = 'scripts/gate/gate-ledger.jsonl'

export const CODE_TREE_EXCLUDED: readonly string[] = [LEDGER_PATH]
export const CODE_TREE_EXCLUDED_PREFIXES: readonly string[] = ['docs/releases/']

export const RELEASE_STAMPS: ReadonlyMap<string, RegExp> = new Map([
  ['package.json', /(?<=^ {2}"version": ")[^"]*(?=",?$)/m],
  ['THIRD_PARTY_NOTICES.md', /(?<=for Mercury )\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?(?=\. )/],
  [
    'docs/README.md',
    /\[[^\]\n]+\]\(releases\/[^)\n]+\.md\)\s+is the newest tag;(?:\s+\[[^\]\n]+\]\(releases\/[^)\n]+\.md\)\s+is ready for\s+the tag;)?\s+\[[^\]\n]+\]\(releases\/[^)\n]+\.md\)\s+is queued\./,
  ],
  ['src/models/sign-in/oauth/oauth.ts', /(?<=^export const ANTHROPIC_CLIENT_CONTRACT_AS_OF = ')[0-9-]*(?='$)/m],
  ['src/models/roads/nous/nousClientContract.ts', /(?<=^export const NOUS_CLIENT_CONTRACT_AS_OF = ')[0-9-]*(?='$)/m],
  ['src/models/roads/gemini/antigravityClientContract.ts', /(?<=^export const ANTIGRAVITY_CLIENT_CONTRACT_AS_OF = ')[0-9-]*(?='$)/m],
])

export const LEDGER_SCHEMA = 3 as const
type LedgerSchema = 1 | 2 | 3
const schemaOf = (row: GateLedgerRow): LedgerSchema => (row.schema === 2 || row.schema === 3 ? row.schema : 1)

type ShardStatus = 'success' | 'failure' | 'missing' | 'duplicated'

type LedgerKind = 'local' | 'hosted' | 'hosted-drives' | 'windows-ui' | 'windows-functional' | 'windows-launcher'
const LEDGER_KINDS: readonly LedgerKind[] = ['local', 'hosted', 'hosted-drives', 'windows-ui', 'windows-functional', 'windows-launcher']

export const ADVISORY_KINDS = ADVISORY as readonly LedgerKind[]
export const isAdvisoryKind = (kind: string): boolean => (ADVISORY_KINDS as readonly string[]).includes(kind)

type VerdictScope = 'release' | 'drives' | 'all' | 'suites'
const VERDICT_SCOPES: readonly VerdictScope[] = ['release', 'drives', 'all', 'suites']

interface GateLedgerRow {
  schema: LedgerSchema
  recordedAt: string
  commit: string
  codeTree: string
  lockfileDigest: string
  toolchain: { node: string; bun: string }
  declaredToolchain: { node: string; bun: string }
  kind: LedgerKind
  scope?: VerdictScope
  deferred?: Record<string, string[]>
  runId: string | null
  ok: boolean
  shardResults: Array<{ name: string; status: ShardStatus; durationSec?: number }>
  coveredRange: { from: string | null; to: string; commits: number }
}

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function stampedBlob(blob: string, stamp: RegExp): string {
  const body = git(['cat-file', 'blob', blob])
  return `stamped:${createHash('sha256').update(body.replace(stamp, '')).digest('hex')}`
}

function codeTreeEntries(rev: string, schema: LedgerSchema): Map<string, string> {
  const entries = new Map<string, string>()
  for (const line of git(['ls-tree', '-r', '--full-tree', rev]).split('\n')) {
    if (!line) continue
    const tab = line.indexOf('\t')
    if (tab === -1) {
      entries.set(line, line)
      continue
    }
    const path = line.slice(tab + 1)
    if (CODE_TREE_EXCLUDED.includes(path)) continue
    if (schema >= 2 && CODE_TREE_EXCLUDED_PREFIXES.some(prefix => path.startsWith(prefix))) continue
    const stamp = schema >= 3 ? RELEASE_STAMPS.get(path) : undefined
    if (stamp === undefined) {
      entries.set(path, line)
      continue
    }
    const [mode, type, blob] = line.slice(0, tab).split(' ')
    entries.set(path, `${mode} ${type} ${stampedBlob(blob!, stamp)}\t${path}`)
  }
  return entries
}

export function computeCodeTree(rev = 'HEAD', schema: LedgerSchema = LEDGER_SCHEMA): string {
  return createHash('sha256').update([...codeTreeEntries(rev, schema).values()].sort().join('\n')).digest('hex')
}

function codeTreeMoves(from: string, to: string): string[] {
  const before = codeTreeEntries(from, LEDGER_SCHEMA)
  const after = codeTreeEntries(to, LEDGER_SCHEMA)
  return [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path)).sort()
}

function lockfileDigest(rev = 'HEAD'): string {
  try {
    const raw = execFileSync('git', ['show', `${rev}:bun.lock`], {
      cwd: ROOT,
      maxBuffer: 64 * 1024 * 1024,
    })
    return createHash('sha256').update(raw).digest('hex')
  } catch {
    return 'absent'
  }
}

export function declaredToolchain(rev = 'HEAD'): { node: string; bun: string } {
  let node = 'unknown'
  let bun = 'unknown'
  try {
    node = execFileSync('git', ['show', `${rev}:.node-version`], {
      cwd: ROOT,
      encoding: 'utf8',
    }).trim()
  } catch {
  }
  try {
    const gate = execFileSync('git', ['show', `${rev}:.github/workflows/gate.yml`], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    const m = gate.match(/bun-version:\s*(\d+\.\d+\.\d+)/) ?? gate.match(/bun-v(\d+\.\d+\.\d+)/)
    if (m) bun = m[1]!
  } catch {
  }
  return { node, bun }
}

const ranDeclaredToolchain = (row: GateLedgerRow, declared: { node: string; bun: string }): boolean =>
  (row.toolchain.node === declared.node || row.toolchain.node === `v${declared.node}`) && row.toolchain.bun === declared.bun

function isAncestor(commit: string, of: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, of], { cwd: ROOT, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function ledgerFile(): string {
  return join(ROOT, LEDGER_PATH)
}

export function readLedger(): GateLedgerRow[] {
  const file = ledgerFile()
  if (!existsSync(file)) return []
  const rows: GateLedgerRow[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      rows.push(JSON.parse(trimmed) as GateLedgerRow)
    } catch {
      throw new Error(`gate ledger: malformed row — ${trimmed.slice(0, 120)}`)
    }
  }
  return rows
}

function appendRow(row: GateLedgerRow): void {
  appendFileSync(ledgerFile(), `${JSON.stringify(row)}\n`)
}

interface EligibilityQuery {
  rev?: string
  kind?: LedgerKind | 'any'
  requireDeclaredToolchain?: boolean
}

type EligibilityResult =
  | { eligible: true; row: GateLedgerRow; codeTree: string }
  | { eligible: false; reason: string; codeTree: string }

function findVerdict(q: EligibilityQuery = {}): EligibilityResult {
  const rev = q.rev ?? 'HEAD'
  const kind = q.kind ?? 'any'
  const treeBySchema: Record<LedgerSchema, string> = { 1: computeCodeTree(rev, 1), 2: computeCodeTree(rev, 2), 3: computeCodeTree(rev, 3) }
  const codeTree = treeBySchema[LEDGER_SCHEMA]
  const lockfile = lockfileDigest(rev)
  const declared = declaredToolchain(rev)

  if (kind !== 'any' && isAdvisoryKind(kind)) {
    return { eligible: false, reason: `a "${kind}" verdict is advisory — it reports the drives and verifies nothing`, codeTree }
  }
  const rows = readLedger().filter(r => answersWholeTree(r) && r.codeTree === treeBySchema[schemaOf(r)])
  if (rows.length === 0) {
    return { eligible: false, reason: 'no green verdict recorded for this codeTree', codeTree }
  }
  const byKind = kind === 'any' ? rows : rows.filter(r => r.kind === kind)
  if (byKind.length === 0) {
    return {
      eligible: false,
      reason: `a green verdict exists for this codeTree but none of kind "${kind}" (found: ${[...new Set(rows.map(r => r.kind))].join(', ')})`,
      codeTree,
    }
  }
  const byLock = byKind.filter(r => r.lockfileDigest === lockfile)
  if (byLock.length === 0) {
    return {
      eligible: false,
      reason: 'the recorded verdict was taken against a different lockfile digest',
      codeTree,
    }
  }
  if (q.requireDeclaredToolchain) {
    const ok = byLock.filter(r => ranDeclaredToolchain(r, declared))
    if (ok.length === 0) {
      const seen = byLock.map(r => `${r.toolchain.node}/${r.toolchain.bun}`).join(', ')
      return {
        eligible: false,
        reason: `the recorded verdict did not run on the toolchain this tree pins (node ${declared.node}, bun ${declared.bun}; recorded: ${seen})`,
        codeTree,
      }
    }
    return { eligible: true, row: ok[ok.length - 1]!, codeTree }
  }
  return { eligible: true, row: byLock[byLock.length - 1]!, codeTree }
}


type CarryResult =
  | { carried: true; base: GateLedgerRow; moved: string[]; suites: Array<{ suite: string; runId: string | null }>; codeTree: string }
  | { carried: false; reason: string; owed: string[]; codeTree: string }

const CARRY_PATHS: readonly string[] = ['scripts/', 'docs/', '.github/', 'design-system/']

const suitesAt = (rev: string): string[] =>
  git(['ls-tree', '-r', '--name-only', rev, '--', 'scripts']).split('\n').flatMap(line => /^scripts\/([^/]+)\/run-all\.sh$/.exec(line)?.[1] ?? [])

export async function carryVerdict(rev = 'HEAD'): Promise<CarryResult> {
  const codeTree = computeCodeTree(rev, LEDGER_SCHEMA)
  const refuse = (reason: string, owed: string[] = []): CarryResult => ({ carried: false, reason, owed, codeTree })
  const target = git(['rev-parse', rev]).trim()
  if (target !== git(['rev-parse', 'HEAD']).trim()) return refuse('a carry plans with the watch lines of the checked-out tree: check out the tip first')
  const dirty = git(['status', '--porcelain']).split('\n').filter(Boolean).map(line => line.slice(3))
  if (dirty.length > 0) {
    return refuse(`the carry plans from the files on disk and ${dirty.length} differ from HEAD; commit or remove them first: ${dirty.slice(0, 5).join(', ')}`)
  }
  const lockfile = lockfileDigest(rev)
  const declared = declaredToolchain(rev)
  const hosted = readLedger().filter(r => r.ok === true && r.kind === 'hosted' && r.schema === LEDGER_SCHEMA && ranDeclaredToolchain(r, declared))
  const base = hosted.filter(r => answersWholeTree(r) && isAncestor(r.commit, target)).at(-1)
  if (base === undefined) {
    return refuse(`no green hosted verdict of the whole tree, run on the toolchain this tree pins (node ${declared.node}, bun ${declared.bun}), on an ancestor of this tip`)
  }
  const from = `the verdict of ${base.commit.slice(0, 12)} (run ${base.runId ?? 'local'})`
  if (base.lockfileDigest !== lockfile) return refuse(`the lockfile moved since ${from}`)
  const moved = codeTreeMoves(base.commit, target)
  const { isPackedDocPage } = await import('../../src/integrations/skills/bundled/mercuryDocsPages.ts')
  const product = moved.filter(path => isPackedDocPage(path) || (!CARRY_PATHS.some(prefix => path.startsWith(prefix)) && !/^[^/]+\.md$/.test(path)))
  if (product.length > 0) {
    return refuse(`only a mend under ${CARRY_PATHS.join(', ')} or of a top-level page carries: the bundle and its packs are built from the rest, and the reader's map stops at the first src file a member touches; read the whole tree for ${product.slice(0, 5).join(', ')}`)
  }
  const anchor: SliceAnchor = {
    treeSha: git(['rev-parse', `${base.commit}^{tree}`]).trim(),
    source: `hosted verdict ${base.runId ?? 'local'}`,
    headSha: base.commit,
    ageCommits: Number(git(['rev-list', '--count', `${base.commit}..${target}`]).trim()),
    read: base.shardResults.filter(shard => shard.status === 'success').map(shard => shard.name),
    present: suitesAt(base.commit),
    fullRunS: null,
  }
  let plan: Awaited<ReturnType<typeof import('../verify/planReading.ts').planReading>>
  let deep: Record<string, string[]> = {}
  try {
    if (moved.length > 0) {
      const { computedBuilt, computedDeep, computedUnread } = await import('../verify/watchGraph.ts')
      const unread = computedUnread(ROOT)
      if (unread.length > 0) {
        return refuse(`the watch reader could not read ${unread.length} file(s), so what reaches through them is unknown; make each readable, or read the whole tree: ${unread.slice(0, 5).join(' · ')}`)
      }
      const built = new Set(computedBuilt(ROOT))
      const building = moved.filter(path => built.has(path))
      if (building.length > 0) return refuse(`build.ts reads these files, so the bundle moves with them; read the whole tree for ${building.slice(0, 5).join(', ')}`)
      deep = computedDeep(ROOT)
    }
    const { fixedTuning, planReading, seedDurations } = await import('../verify/planReading.ts')
    plan = await planReading(ROOT, moved, anchor, seedDurations(ROOT), fixedTuning())
  } catch (error) {
    return refuse(`the computed watch map could not be read (${error instanceof Error ? error.message.split('\n')[0] : String(error)}), so the whole tree is read again`)
  }
  if (plan.kind !== 'run') {
    const unclassified = plan.ledger.selection?.unclassified ?? []
    return refuse(
      `the planner reads the whole tree for the ${moved.length} file(s) moved since ${from} (${plan.reason}): ${plan.message}${unclassified.length > 0 ? `: ${unclassified.slice(0, 5).join(', ')}` : ''}`,
    )
  }
  const read = new Set(anchor.read)
  const behind = Object.entries(deep).filter(([suite, files]) => read.has(suite) && files.some(file => moved.includes(file))).map(([suite]) => suite)
  const fresh = hosted.filter(r => r.codeTree === codeTree && r.lockfileDigest === lockfile)
  const suites = [...new Set([...plan.suites, ...behind])].sort().map(suite => ({ suite, row: fresh.findLast(r => r.shardResults.some(shard => shard.name === suite && shard.status === 'success')) }))
  const owed = suites.filter(entry => entry.row === undefined).map(entry => entry.suite)
  if (owed.length > 0) return refuse(`${from} carries but for ${owed.length} suite(s) the moved files reach, read on this tree: ${owed.join(' ')}`, owed)
  return { carried: true, base, moved, suites: suites.map(entry => ({ suite: entry.suite, runId: entry.row?.runId ?? null })), codeTree }
}


interface VerdictFile {
  ok?: unknown
  pass?: unknown
  fail?: unknown
  headSha?: unknown
  treeSha?: unknown
  dirty?: unknown
  durations?: Record<string, number>
  missing?: unknown
  duplicated?: unknown
  scope?: unknown
  deferred?: unknown
}

function shardsFrom(v: VerdictFile): GateLedgerRow['shardResults'] {
  const out: GateLedgerRow['shardResults'] = []
  const durations = v.durations ?? {}
  for (const name of (Array.isArray(v.pass) ? v.pass : []) as string[]) {
    out.push({ name, status: 'success', ...(durations[name] !== undefined && { durationSec: durations[name] }) })
  }
  for (const name of (Array.isArray(v.fail) ? v.fail : []) as string[]) {
    out.push({ name, status: 'failure', ...(durations[name] !== undefined && { durationSec: durations[name] }) })
  }
  for (const name of (Array.isArray(v.missing) ? v.missing : []) as string[]) {
    out.push({ name, status: 'missing' })
  }
  for (const name of (Array.isArray(v.duplicated) ? v.duplicated : []) as string[]) {
    out.push({ name, status: 'duplicated' })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

interface RecordOptions {
  verdictPath: string
  kind: LedgerKind
  runId?: string | null
  toolchain?: { node: string; bun: string }
}

function rowFromVerdict(opts: RecordOptions): GateLedgerRow {
  const v = JSON.parse(readFileSync(opts.verdictPath, 'utf8')) as VerdictFile
  if (v.ok !== true) throw new Error('gate ledger: refusing to record a verdict that is not green')
  const scope: VerdictScope = v.scope === undefined ? 'all' : (v.scope as VerdictScope)
  if (!VERDICT_SCOPES.includes(scope)) {
    throw new Error(`gate ledger: verdict scope "${String(v.scope)}" is not ${VERDICT_SCOPES.join('|')}`)
  }
  if (opts.kind === 'hosted-drives' && scope !== 'drives') {
    throw new Error(`gate ledger: --kind hosted-drives records a drives-scope verdict; this one is scope "${scope}"`)
  }
  if (opts.kind !== 'hosted-drives' && scope === 'drives') {
    throw new Error('gate ledger: a drives-scope verdict is a report, never the release verdict — record it with --kind hosted-drives')
  }
  const deferred =
    v.deferred !== null && typeof v.deferred === 'object' && !Array.isArray(v.deferred)
      ? (v.deferred as Record<string, string[]>)
      : undefined
  const commit = typeof v.headSha === 'string' ? v.headSha : ''
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error('gate ledger: verdict has no resolvable headSha')
  }
  if (v.dirty === true) {
    throw new Error('gate ledger: refusing a verdict taken against a dirty tree')
  }
  if (typeof v.treeSha === 'string') {
    const commitTree = git(['rev-parse', `${commit}^{tree}`]).trim()
    if (v.treeSha !== commitTree) {
      throw new Error(
        `gate ledger: the verdict's content tree (${v.treeSha.slice(0, 12)}) is not the commit's tree (${commitTree.slice(0, 12)}) — commit the verified content first`,
      )
    }
  }

  const previous = readLedger().filter(answersWholeTree)
  const last = previous[previous.length - 1] ?? null
  let commits = 0
  if (last) {
    try {
      commits = Number(git(['rev-list', '--count', `${last.commit}..${commit}`]).trim())
    } catch {
      commits = 0
    }
  }

  const bunVersion = (globalThis as { Bun?: { version?: string } }).Bun?.version ?? 'unknown'
  return {
    schema: LEDGER_SCHEMA,
    recordedAt: new Date().toISOString(),
    commit,
    codeTree: computeCodeTree(commit),
    lockfileDigest: lockfileDigest(commit),
    toolchain: opts.toolchain ?? { node: process.version, bun: bunVersion },
    declaredToolchain: declaredToolchain(commit),
    kind: opts.kind,
    scope,
    ...(deferred !== undefined && { deferred }),
    runId: opts.runId ?? null,
    ok: true,
    shardResults: shardsFrom(v),
    coveredRange: { from: last?.commit ?? null, to: commit, commits },
  }
}


function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? undefined : process.argv[i + 1]
}

if (import.meta.main) {
  const cmd = process.argv[2] ?? 'show'
  try {
    if (cmd === 'record') {
      const kind = (arg('kind') ?? 'local') as LedgerKind
      if (!LEDGER_KINDS.includes(kind)) throw new Error(`gate ledger: --kind wants ${LEDGER_KINDS.join('|')} (got "${kind}")`)
      const verdictPath = arg('verdict')
      if (!verdictPath) throw new Error('gate ledger: --verdict <path> is required')
      const tc = arg('toolchain')
      let toolchain: { node: string; bun: string } | undefined
      if (tc) {
        const [tcNode, tcBun] = tc.split('/')
        if (!tcNode || !tcBun) throw new Error('gate ledger: --toolchain wants <node>/<bun>, e.g. v24.18.0/1.3.11')
        toolchain = { node: tcNode, bun: tcBun }
      }
      const row = rowFromVerdict({ verdictPath, kind, runId: arg('run-id') ?? null, toolchain })
      const existing = readLedger()
      if (existing.some(r => r.commit === row.commit && r.kind === row.kind && r.runId === row.runId)) {
        console.log(`gate ledger: row already present for ${row.commit.slice(0, 12)} (${row.kind})`)
        process.exit(0)
      }
      appendRow(row)
      const deferredNote = row.deferred ? ` · deferred ${Object.entries(row.deferred).map(([k, v]) => `${v.length} to ${k}`).join(', ')}` : ''
      console.log(
        `gate ledger: recorded ${row.kind} verdict (${row.scope ?? 'all'} scope) for ${row.commit.slice(0, 12)} · codeTree ${row.codeTree.slice(0, 12)} · ${row.shardResults.length} suites${deferredNote} · covers ${row.coveredRange.commits} commit(s)`,
      )
      process.exit(0)
    }

    if (cmd === 'check') {
      const res = findVerdict({
        rev: arg('rev') ?? 'HEAD',
        kind: (arg('kind') ?? 'any') as LedgerKind | 'any',
        requireDeclaredToolchain: process.argv.includes('--require-toolchain'),
      })
      if (res.eligible) {
        if (process.argv.includes('--exact-tree')) {
          const differ = git(['diff', '--name-only', '-z', res.row.commit, arg('rev') ?? 'HEAD']).split('\0').filter(path => path !== '' && path !== LEDGER_PATH)
          if (differ.length > 0) {
            console.log(`❌ not the exact tree: the ${res.row.kind} verdict ${res.row.runId ?? '(local)'} read ${res.row.commit.slice(0, 12)}, and ${differ.length} file(s) differ beyond the ledger: ${differ.slice(0, 5).join(', ')}`)
            process.exit(1)
          }
        }
        console.log(
          `✅ verified: ${res.row.kind} verdict ${res.row.runId ?? '(local)'} at ${res.row.commit.slice(0, 12)} · codeTree ${res.codeTree.slice(0, 12)}${process.argv.includes('--exact-tree') ? ' · the exact tree but for the ledger' : ''}`,
        )
        process.exit(0)
      }
      console.log(`❌ unverified: ${res.reason} · codeTree ${res.codeTree.slice(0, 12)}`)
      process.exit(1)
    }

    if (cmd === 'carry') {
      const res = await carryVerdict(arg('rev') ?? 'HEAD')
      const say = process.argv.includes('--owed') ? console.error : console.log
      if (res.carried) {
        say(`✅ carried: hosted verdict ${res.base.runId ?? '(local)'} at ${res.base.commit.slice(0, 12)} · ${res.moved.length} moved file(s) · ${res.suites.length === 0 ? 'no suite reached' : res.suites.map(entry => `${entry.suite} (${entry.runId ?? 'local'})`).join(', ')} · codeTree ${res.codeTree.slice(0, 12)}`)
        process.exit(0)
      }
      say(`❌ not carried: ${res.reason} · codeTree ${res.codeTree.slice(0, 12)}`)
      if (process.argv.includes('--owed')) console.log(res.owed.join(' '))
      process.exit(1)
    }

    if (cmd === 'code-tree') {
      console.log(computeCodeTree(arg('rev') ?? 'HEAD'))
      process.exit(0)
    }

    const rows = readLedger()
    const limit = Number(arg('limit') ?? 10)
    console.log(`gate ledger — ${rows.length} row(s) at ${LEDGER_PATH}`)
    for (const r of rows.slice(-limit)) {
      const red = r.shardResults.filter(s => s.status !== 'success').length
      console.log(
        `  ${r.recordedAt.slice(0, 19)}  ${r.kind.padEnd(13)}  ${(r.scope ?? 'all').padEnd(7)}  ${r.commit.slice(0, 12)}  codeTree ${r.codeTree.slice(0, 12)}  ${r.shardResults.length} suites${red ? ` (${red} not green)` : ''}  covers ${r.coveredRange.commits}`,
      )
    }
    process.exit(0)
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e))
    process.exit(2)
  }
}
