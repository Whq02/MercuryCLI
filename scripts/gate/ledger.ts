#!/usr/bin/env bun

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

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

export const ADVISORY_KINDS: readonly LedgerKind[] = ['hosted-drives']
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

export function computeCodeTree(rev = 'HEAD', schema: LedgerSchema = LEDGER_SCHEMA): string {
  const raw = git(['ls-tree', '-r', '--full-tree', rev])
  const lines = raw
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      const tab = line.indexOf('\t')
      if (tab === -1) return [line]
      const path = line.slice(tab + 1)
      if (CODE_TREE_EXCLUDED.includes(path)) return []
      if (schema >= 2 && CODE_TREE_EXCLUDED_PREFIXES.some(prefix => path.startsWith(prefix))) return []
      const stamp = schema >= 3 ? RELEASE_STAMPS.get(path) : undefined
      if (stamp === undefined) return [line]
      const [mode, type, blob] = line.slice(0, tab).split(' ')
      return [`${mode} ${type} ${stampedBlob(blob!, stamp)}\t${path}`]
    })
    .sort()
  return createHash('sha256').update(lines.join('\n')).digest('hex')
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
  const rows = readLedger().filter(r => r.ok && !isAdvisoryKind(r.kind) && r.scope !== 'suites' && r.codeTree === treeBySchema[schemaOf(r)])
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
    const ok = byLock.filter(
      r =>
        (r.toolchain.node === declared.node ||
          r.toolchain.node === `v${declared.node}`) &&
        r.toolchain.bun === declared.bun,
    )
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
  | { carried: false; reason: string; codeTree: string }

function codeTreeMoves(from: string, to: string): string[] {
  const paths = git(['diff', '--name-only', '-z', from, to]).split('\0').filter(Boolean)
  return paths.filter(path => {
    if (CODE_TREE_EXCLUDED.includes(path) || CODE_TREE_EXCLUDED_PREFIXES.some(prefix => path.startsWith(prefix))) return false
    const stamp = RELEASE_STAMPS.get(path)
    if (stamp === undefined) return true
    const blob = (rev: string): string | null => {
      try {
        return stampedBlob(git(['show', `${rev}:${path}`]), stamp)
      } catch {
        return null
      }
    }
    return blob(from) !== blob(to)
  })
}

export async function carryVerdict(rev = 'HEAD'): Promise<CarryResult> {
  const codeTree = computeCodeTree(rev, LEDGER_SCHEMA)
  const target = git(['rev-parse', rev]).trim()
  const head = git(['rev-parse', 'HEAD']).trim()
  if (target !== head) return { carried: false, reason: 'a carry reads the watch lines of the checked-out tree: check out the tip first', codeTree }
  const rows = readLedger().filter(r => r.ok && r.kind === 'hosted' && r.schema === LEDGER_SCHEMA)
  const bases = rows.filter(r => r.scope !== 'suites' && (() => {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', r.commit, target], { cwd: ROOT, stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  })())
  const base = bases[bases.length - 1]
  if (base === undefined) return { carried: false, reason: 'no green hosted verdict of the whole tree on an ancestor of this tip', codeTree }
  const moved = codeTreeMoves(base.commit, target)
  const { loadImpactManifest, selectImpact } = await import('../verify/impactManifest.ts')
  const selection = selectImpact(loadImpactManifest(ROOT), moved)
  if (selection.unclassified.length > 0) {
    return { carried: false, reason: `files no suite watches moved since ${base.commit.slice(0, 12)}, so the whole tree is read again: ${selection.unclassified.slice(0, 5).join(', ')}`, codeTree }
  }
  const fresh = rows.filter(r => r.codeTree === codeTree && r.lockfileDigest === lockfileDigest(rev))
  const suites = [...selection.suites].sort().map(suite => {
    const row = [...fresh].reverse().find(r => r.shardResults.some(shard => shard.name === suite && shard.status === 'success'))
    return { suite, runId: row === undefined ? undefined : row.runId }
  })
  const owed = suites.filter(entry => entry.runId === undefined).map(entry => entry.suite)
  if (owed.length > 0) return { carried: false, reason: `the verdict of ${base.commit.slice(0, 12)} carries but for ${owed.length} suite(s) the moved files reach, read on this tree: ${owed.join(' ')}`, codeTree }
  if (base.lockfileDigest !== lockfileDigest(rev)) return { carried: false, reason: 'the lockfile moved since the carried verdict', codeTree }
  return { carried: true, base, moved, suites: suites.map(entry => ({ suite: entry.suite, runId: entry.runId ?? null })), codeTree }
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
    throw new Error(`gate ledger: verdict scope "${String(v.scope)}" is not release|drives|all`)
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

  const previous = readLedger().filter(r => r.ok)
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
        console.log(
          `✅ verified: ${res.row.kind} verdict ${res.row.runId ?? '(local)'} at ${res.row.commit.slice(0, 12)} · codeTree ${res.codeTree.slice(0, 12)}`,
        )
        process.exit(0)
      }
      console.log(`❌ unverified: ${res.reason} · codeTree ${res.codeTree.slice(0, 12)}`)
      process.exit(1)
    }

    if (cmd === 'carry') {
      const res = await carryVerdict(arg('rev') ?? 'HEAD')
      if (res.carried) {
        console.log(`✅ carried: hosted verdict ${res.base.runId ?? '(local)'} at ${res.base.commit.slice(0, 12)} · ${res.moved.length} moved file(s) · ${res.suites.length === 0 ? 'no suite reached' : res.suites.map(entry => `${entry.suite} (${entry.runId ?? 'local'})`).join(', ')} · codeTree ${res.codeTree.slice(0, 12)}`)
        process.exit(0)
      }
      console.log(`❌ not carried: ${res.reason} · codeTree ${res.codeTree.slice(0, 12)}`)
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
