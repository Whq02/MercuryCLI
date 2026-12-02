
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { registerOwnerScopedStore } from '../../engine/run-owner/ownerLifecycle.js'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { OwnerScopedStore } from '../../engine/run-owner/ownerScopedStore.js'
import { recordCanonicalEvidence } from '../../engine/runtime-kernel/evidencePlane.js'
import { beginTransaction, transitionTransaction } from '../../engine/runtime-kernel/transactionPlane.js'
import type { GitPlan, GitPlanGroup, GitPlanState } from './contracts.js'
import { git, gitStatus, hunkId, isGitRepo } from './observe.js'
import { gitArgs, gitFilterSkipMessages } from '../git/spawnArgs.js'
import { passedOver } from '../errors/passedOver.js'
import { LeaseRefusedError, leaseRefusalFor, writeUnderLease } from '../../crew/leases/door.js'

const PLAN_RING = 16

interface OwnerPlans {
  plans: Map<string, GitPlan>
  order: string[]
  evicted: Set<string>
}

const store = new OwnerScopedStore<OwnerPlans>({
  name: 'git-plan',
  create: () => ({ plans: new Map(), order: [], evicted: new Set() }),
  cap: 32,
})
registerOwnerScopedStore(store)

export function getPlan(owner: OwnerKey, id: string): GitPlan | undefined {
  return store.peek(owner)?.plans.get(id)
}

export function findPlan(id: string): GitPlan | undefined {
  for (const owner of store.owners()) {
    const found = store.peek(owner)?.plans.get(id)
    if (found) return found
  }
  return undefined
}

export function listPlans(owner: OwnerKey): GitPlan[] {
  const owned = store.peek(owner)
  if (!owned) return []
  return owned.order.map(id => owned.plans.get(id)!).filter(Boolean)
}

export function planExpired(owner: OwnerKey, id: string): boolean {
  return store.peek(owner)?.evicted.has(id) ?? false
}

function remember(owner: OwnerKey, plan: GitPlan): void {
  const owned = store.get(owner)
  if (!owned.plans.has(plan.id)) owned.order.push(plan.id)
  owned.plans.set(plan.id, plan)
  while (owned.order.length > PLAN_RING) {
    const dropped = owned.order.shift()!
    owned.plans.delete(dropped)
    owned.evicted.add(dropped)
  }
}

function setPlanState(owner: OwnerKey, id: string, state: GitPlanState, patch: Partial<GitPlan> = {}): GitPlan | undefined {
  const owned = store.peek(owner)
  const cur = owned?.plans.get(id)
  if (!owned || !cur) return undefined
  const next = { ...cur, ...patch, state }
  owned.plans.set(id, next)
  return next
}


interface RawHunk {
  id: string
  file: string
  header: string
  raw: string[]
}

interface RawFilePatch {
  file: string
  headerLines: string[]
  hunks: RawHunk[]
}

function parseRawPatches(raw: string): RawFilePatch[] {
  const out: RawFilePatch[] = []
  let cur: RawFilePatch | null = null
  let hunk: { header: string; lines: string[] } | null = null
  const flushHunk = (): void => {
    if (cur && hunk) {
      cur.hunks.push({
        id: hunkId(cur.file, hunk.header, hunk.lines.join('\n')),
        file: cur.file,
        header: hunk.header,
        raw: hunk.lines,
      })
    }
    hunk = null
  }
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      flushHunk()
      const m = line.match(/ b\/(.+)$/)
      cur = { file: m ? m[1]! : '', headerLines: [line], hunks: [] }
      out.push(cur)
    } else if (line.startsWith('@@')) {
      flushHunk()
      hunk = { header: line, lines: [] }
    } else if (hunk) {
      if (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line === '\\ No newline at end of file') {
        hunk.lines.push(line)
      }
    } else if (cur) {
      cur.headerLines.push(line)
    }
  }
  flushHunk()
  return out
}

function simulateHunkSequence(
  root: string,
  groups: GitPlanGroup[],
  patches: Map<string, RawFilePatch>,
): string | null {
  const tmpIndex = path.join(tmpdir(), `mercury-gitplan-sim-${process.pid}-${Date.now()}`)
  const env = { ...subprocessEnv(), GIT_INDEX_FILE: tmpIndex }
  try {
    execFileSync('git', gitArgs(['read-tree', 'HEAD'], root), { windowsHide: true, cwd: root, env, timeout: 30_000 })
    for (const [gi, g] of groups.entries()) {
      for (const [file, ids] of Object.entries(g.hunks ?? {})) {
        const patch = patches.get(file)
        if (!patch) continue
        const chosen = patch.hunks.filter(h => ids.includes(h.id))
        if (chosen.length === 0) continue
        const patchText = `${[...patch.headerLines, ...chosen.flatMap(h => [h.header, ...h.raw])].join('\n')}\n`
        try {
          execFileSync('git', gitArgs(['apply', '--cached', '--whitespace=nowarn', '-'], root), {
            windowsHide: true,
            cwd: root,
            env,
            input: patchText,
            timeout: 30_000,
          })
        } catch (e) {
          return `group ${gi + 1} ('${g.message.slice(0, 40)}'), file '${file}': ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`
        }
      }
    }
    return null
  } catch (e) {
    return `simulation setup failed: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`
  } finally {
    try {
      rmSync(tmpIndex, { force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}


interface PlanRefusal {
  state: 'refused'
  reason: string
}

function dependencyOrder(groups: GitPlanGroup[]): { groups: GitPlanGroup[]; originalGroups?: number[] } | PlanRefusal {
  if (!groups.some(g => g.dependsOn !== undefined)) return { groups }
  const dependencies: number[][] = []
  for (const [i, group] of groups.entries()) {
    const unique = [...new Set(group.dependsOn ?? [])]
    for (const reference of unique) {
      if (!Number.isSafeInteger(reference) || reference < 0) return { state: 'refused', reason: `group ${i} dependsOn ${reference} is not a whole non-negative group reference` }
      if (reference >= groups.length) return { state: 'refused', reason: `group ${i} dependsOn unknown group ${reference}` }
      if (reference === i) return { state: 'refused', reason: `group ${i} depends on itself` }
    }
    dependencies.push(unique)
  }
  const incoming = dependencies.map(d => d.length)
  const followers = groups.map(() => [] as number[])
  dependencies.forEach((deps, i) => deps.forEach(d => followers[d]!.push(i)))
  const ordered = incoming.flatMap((n, i) => n === 0 ? [i] : [])
  for (let next = 0; next < ordered.length; next++) {
    for (const follower of followers[ordered[next]!]!) {
      incoming[follower]!--
      if (incoming[follower] === 0) ordered.push(follower)
    }
  }
  if (ordered.length !== groups.length) {
    const chain: number[] = []
    let current = incoming.findIndex(n => n > 0)
    while (!chain.includes(current)) {
      chain.push(current)
      current = dependencies[current]!.find(d => incoming[d]! > 0)!
    }
    return { state: 'refused', reason: `dependency cycle: groups ${[...chain.slice(chain.indexOf(current)), current].join(' → ')}` }
  }
  return {
    groups: ordered.map(i => ({ ...groups[i]!, files: [...groups[i]!.files], ...(groups[i]!.hunks ? { hunks: Object.fromEntries(Object.entries(groups[i]!.hunks!).map(([file, ids]) => [file, [...ids]])) } : {}), ...(groups[i]!.checks ? { checks: [...groups[i]!.checks!] } : {}), ...(groups[i]!.dependsOn !== undefined ? { dependsOn: dependencies[i] } : {}) })),
    originalGroups: ordered,
  }
}

function planRecovery(plan: GitPlan, completed: number): NonNullable<GitPlan['recovery']> {
  const order = plan.originalGroups ?? plan.groups.map((_, i) => i)
  const remainingGroups = order.slice(completed)
  const firstUnapplied = remainingGroups[0] ?? null
  const blocked = new Set<number>()
  if (firstUnapplied !== null) blocked.add(firstUnapplied)
  for (let i = completed + 1; i < plan.groups.length; i++) {
    if (plan.groups[i]!.dependsOn?.some(d => blocked.has(d))) blocked.add(order[i]!)
  }
  if (firstUnapplied !== null) blocked.delete(firstUnapplied)
  return { firstUnapplied, blockedDependents: [...blocked], remainingGroups }
}

function recoveryLine(recovery: NonNullable<GitPlan['recovery']>): string {
  return `first unapplied: ${recovery.firstUnapplied === null ? '(none)' : `group ${recovery.firstUnapplied}`}; blocked dependents: ${recovery.blockedDependents.join(', ') || '(none)'}; remaining work unchanged; prepare a new plan for that remainder`
}

export function preparePlan(
  owner: OwnerKey,
  root: string,
  groups: GitPlanGroup[],
  mercuryTouched?: ReadonlySet<string>,
): GitPlan | PlanRefusal {
  const ordered = dependencyOrder(groups)
  if ('reason' in ordered) return ordered
  groups = ordered.groups
  const originalGroups = ordered.originalGroups
  const status = gitStatus(root)
  if ('state' in status) return { state: 'refused', reason: status.note }
  if (groups.length === 0) return { state: 'refused', reason: 'a plan needs at least one group' }
  if (groups.some(g => !g.message?.trim())) {
    return { state: 'refused', reason: 'every group needs a commit message' }
  }
  const changed = new Set(status.files.map(f => f.path))
  const seen = new Set<string>()
  const appearances = new Map<string, number>()
  for (const g of groups) {
    if (g.files.length === 0) return { state: 'refused', reason: `group '${g.message.slice(0, 40)}' has no files` }
    for (const f of g.files) {
      if (!changed.has(f)) {
        const prefix = f.endsWith('/') ? f : `${f}/`
        const under = status.files.map(x => x.path).filter(p => p.startsWith(prefix))
        return {
          state: 'refused',
          reason: under.length > 0
            ? `'${f}' is a folder — status lists the changed files under it one by one (${under.join(', ')}); a plan names files`
            : `'${f}' has no changes — a plan names only really-changed files`,
        }
      }
      appearances.set(f, (appearances.get(f) ?? 0) + 1)
      seen.add(f)
    }
    for (const [file, ids] of Object.entries(g.hunks ?? {})) {
      if (!g.files.includes(file)) {
        return { state: 'refused', reason: `hunks name '${file}' which is not in the group's files` }
      }
      if (ids.length === 0) return { state: 'refused', reason: `'${file}' has an empty hunk selection` }
    }
  }
  const spanningFiles = [...appearances.entries()].filter(([, n]) => n > 1).map(([f]) => f)
  for (const f of spanningFiles) {
    for (const g of groups) {
      if (g.files.includes(f) && (g.hunks?.[f]?.length ?? 0) === 0) {
        return {
          state: 'refused',
          reason: `'${f}' appears in more than one group — that is allowed only when EVERY appearance selects explicit hunk ids (op:"diff" lists them); group '${g.message.slice(0, 40)}' selects the whole file`,
        }
      }
    }
    const allIds = groups.filter(g => g.files.includes(f)).map(g => g.hunks![f]!)
    const flat = allIds.flat()
    if (new Set(flat).size !== flat.length) {
      const dupes = flat.filter((id, i) => flat.indexOf(id) !== i)
      return {
        state: 'refused',
        reason: `'${f}': hunk id(s) ${[...new Set(dupes)].join(', ')} are selected by more than one group — one hunk belongs to exactly one commit`,
      }
    }
  }
  const checkedHunkFiles = originalGroups ? [...new Set(groups.flatMap(g => Object.keys(g.hunks ?? {})))] : spanningFiles
  if (checkedHunkFiles.length > 0) {
    const raw = git(root, ['diff', '--no-color', '--unified=3', '--', ...checkedHunkFiles])
    const patches = new Map(parseRawPatches(raw).map(p => [p.file, p]))
    for (const f of checkedHunkFiles) {
      const available = new Set((patches.get(f)?.hunks ?? []).map(h => h.id))
      const wanted = groups.filter(g => g.files.includes(f)).flatMap(g => g.hunks![f]!)
      const missing = wanted.filter(id => !available.has(id))
      if (missing.length > 0) {
        return {
          state: 'refused',
          reason: `'${f}': hunk id(s) ${missing.join(', ')} do not reproduce against the current diff — re-run op:"diff" and re-plan`,
        }
      }
    }
    const sim = simulateHunkSequence(root, groups, patches)
    if (sim !== null) {
      return { state: 'refused', reason: `the commit sequence does not apply cleanly: ${sim} — nothing was staged or committed` }
    }
  }
  const exclusions = status.files.map(f => f.path).filter(p => !seen.has(p))
  const provenance =
    mercuryTouched === undefined
      ? undefined
      : Object.fromEntries(
          status.files.map(f => [
            f.path,
            mercuryTouched.has(path.resolve(root, f.path)) ? ('mercury' as const) : ('external' as const),
          ]),
        )
  const ambiguous = status.files
    .filter(f => f.staged !== '' && f.unstaged !== '' && seen.has(f.path))
    .map(f => f.path)

  const id = `gp-${createHash('sha1')
    .update(JSON.stringify({ digest: status.digest, groups, ...(originalGroups ? { originalGroups } : {}) }))
    .digest('hex')
    .slice(0, 12)}`
  const plan: GitPlan = {
    id,
    createdAt: Date.now(),
    state: 'proposed',
    ...(provenance ? { provenance } : {}),
    root,
    digest: status.digest,
    head: status.head,
    groups,
    ...(originalGroups ? { originalGroups } : {}),
    exclusions,
    ambiguous,
  }
  remember(owner, plan)
  return plan
}


function headSha(root: string): string | null {
  try {
    return git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).trim() || null
  } catch (error) {
    if ((error as { status?: unknown }).status === 1) return null
    throw error
  }
}

interface PlanApplyOutcome {
  state: 'applied'
  plan: GitPlan
  commits: NonNullable<GitPlan['commits']>
}

interface PlanApplyRefusal {
  state: 'refused'
  code: 'absent' | 'stale' | 'already-applied' | 'cancelled' | 'verify' | 'io'
  reason: string
  commitsCreated?: { sha: string; message: string }[]
}

export function applyPlan(
  owner: OwnerKey,
  planId: string,
  opts: { signal?: AbortSignal } = {},
): PlanApplyOutcome | PlanApplyRefusal {
  const plan = getPlan(owner, planId)
  if (!plan) return { state: 'refused', code: 'absent', reason: `no plan '${planId}' in this conversation` }
  if (plan.state === 'applied') {
    return { state: 'refused', code: 'already-applied', reason: `${planId} already applied — commits exist` }
  }
  if (plan.state !== 'proposed') {
    return { state: 'refused', code: 'stale', reason: `${planId} is '${plan.state}'${plan.note ? ` — ${plan.note}` : ''}` }
  }
  if (opts.signal?.aborted) {
    const recovery = plan.originalGroups ? planRecovery(plan, 0) : undefined
    setPlanState(owner, planId, 'cancelled', { note: 'cancelled before applying', ...(recovery ? { recovery } : {}) })
    return { state: 'refused', code: 'cancelled', reason: `cancelled before applying — nothing committed${recovery ? `\n${recoveryLine(recovery)}` : ''}` }
  }

  const now = gitStatus(plan.root)
  if ('state' in now) return { state: 'refused', code: 'io', reason: now.note }
  if (now.digest !== plan.digest) {
    setPlanState(owner, planId, 'stale', { note: 'the tree changed since prepare' })
    return {
      state: 'refused',
      code: 'stale',
      reason: `stale plan — the tree changed since prepare (digest ${plan.digest} → ${now.digest}); re-prepare`,
    }
  }

  const rawPatches = new Map<string, RawFilePatch>()
  const hunkFiles = plan.groups.flatMap(g => Object.keys(g.hunks ?? {}))
  if (hunkFiles.length > 0) {
    const raw = git(plan.root, ['diff', '--no-color', '--unified=3', '--', ...hunkFiles])
    for (const p of parseRawPatches(raw)) rawPatches.set(p.file, p)
  }

  const commits: NonNullable<GitPlan['commits']> = []
  const recovery = () => plan.originalGroups ? planRecovery(plan, commits.length) : undefined
  const suffix = () => { const rest = recovery(); return rest ? `\n${recoveryLine(rest)}` : '' }
  for (const [index, group] of plan.groups.entries()) {
    if (opts.signal?.aborted) {
      setPlanState(owner, planId, 'failed', {
        note: `cancelled after ${commits.length}/${plan.groups.length} commit(s)`,
        commits,
        ...(recovery() ? { recovery: recovery() } : {}),
      })
      return {
        state: 'refused',
        code: 'cancelled',
        reason: `cancelled after ${commits.length} commit(s) — created commits stand, remaining changes untouched${suffix()}`,
        commitsCreated: commits.map(c => ({ sha: c.sha, message: c.message })),
      }
    }
    const tmpIndex = path.join(tmpdir(), `mercury-gitplan-commit-${process.pid}-${Date.now()}-${index}`)
    try {
      const indexEnv = { ...subprocessEnv(), GIT_OPTIONAL_LOCKS: '0', GIT_INDEX_FILE: tmpIndex }
      const gitIndexed = (args: string[], input?: string): string =>
        execFileSync('git', gitArgs(args, plan.root), {
          windowsHide: true,
          cwd: plan.root,
          encoding: 'utf8',
          env: indexEnv,
          timeout: 30_000,
          ...(input === undefined ? { stdio: ['ignore', 'pipe', 'pipe'] as const } : { input }),
        })
      const parent = headSha(plan.root)
      if (parent === null) gitIndexed(['read-tree', '--empty'])
      else gitIndexed(['read-tree', parent])
      for (const file of group.files) {
        const wanted = group.hunks?.[file]
        if (!wanted) {
          gitIndexed(['add', '--', file])
          continue
        }
        const patch = rawPatches.get(file)
        if (!patch) throw new Error(`no worktree patch for '${file}' (hunk selection)`)
        const chosen = patch.hunks.filter(h => wanted.includes(h.id))
        if (chosen.length !== wanted.length) {
          const missing = wanted.filter(id => !patch.hunks.some(h => h.id === id))
          throw new Error(`hunk id(s) no longer reproduce for '${file}': ${missing.join(', ')}`)
        }
        const patchText = `${[...patch.headerLines, ...chosen.flatMap(h => [h.header, ...h.raw])].join('\n')}\n`
        gitIndexed(['apply', '--cached', '--whitespace=nowarn', '-'], patchText)
      }
      const staged = (parent === null ? gitIndexed(['ls-files']) : gitIndexed(['diff', '--cached', '--name-only', parent]))
        .split('\n')
        .filter(Boolean)
        .sort()
      const wantedFiles = [...group.files].sort()
      if (JSON.stringify(staged) !== JSON.stringify(wantedFiles)) {
        throw new Error(`staged set [${staged.join(', ')}] ≠ planned [${wantedFiles.join(', ')}]`)
      }
      if (staged.length === 0) throw new Error('empty staged set — an empty commit is refused')
      gitIndexed(['commit', '--quiet', '--no-verify', '-m', group.message])
      const sha = git(plan.root, ['rev-parse', 'HEAD']).trim()
      const committed = git(plan.root, ['show', '--name-only', '--format=', sha])
        .split('\n')
        .filter(Boolean)
        .sort()
      const txn = beginTransaction({
        owner,
        kind: 'git.commit',
        inputRefs: [`mercury://git/plan/${planId}`],
        expectedVersions: [plan.digest],
      })
      const ev = recordCanonicalEvidence({
        owner,
        kind: 'change',
        origin: 'observed',
        claim: JSON.stringify(committed) === JSON.stringify(wantedFiles)
          ? `git commit ${sha.slice(0, 8)} created (group ${index + 1}/${plan.groups.length}): ${group.message.split('\n')[0]?.slice(0, 80)} — name-only verified ${committed.length} file(s)`
          : `commit ${sha.slice(0, 8)} contains [${committed.join(', ')}] ≠ planned — STOPPED`,
        refs: [`mercury://git/commit/${sha}`, `mercury://git/plan/${planId}`],
        details: { sha, files: committed },
      })
      transitionTransaction(owner, txn.id, 'applying')
      transitionTransaction(owner, txn.id, 'applied', {
        effectRef: `mercury://evidence/${ev.id}`,
        resultRefs: [`mercury://git/commit/${sha}`],
      })
      transitionTransaction(owner, txn.id, 'settled')
      commits.push({ sha, message: group.message, files: committed, transactionId: txn.id })
      git(plan.root, ['reset', '--quiet', '--', ...group.files])
      if (JSON.stringify(committed) !== JSON.stringify(wantedFiles)) {
        setPlanState(owner, planId, 'failed', {
          note: `commit ${sha.slice(0, 8)} contains [${committed.join(', ')}] ≠ planned — STOPPED`,
          commits,
          ...(recovery() ? { recovery: recovery() } : {}),
        })
        return {
          state: 'refused',
          code: 'verify',
          reason: `commit ${sha.slice(0, 8)} contains unplanned content ([${committed.join(', ')}] ≠ [${wantedFiles.join(', ')}]) — application STOPPED; created commits stand (history is never rewritten)${suffix()}`,
          commitsCreated: commits.map(c => ({ sha: c.sha, message: c.message })),
        }
      }
    } catch (err) {
      setPlanState(owner, planId, 'failed', {
        note: `group ${index + 1} failed: ${(err as Error).message.slice(0, 200)}`,
        commits,
        ...(recovery() ? { recovery: recovery() } : {}),
      })
      return {
        state: 'refused',
        code: 'io',
        reason: `group ${index + 1}/${plan.groups.length} FAILED (${(err as Error).message.slice(0, 200)}) — ${commits.length} earlier commit(s) stand; working content untouched${suffix()}`,
        commitsCreated: commits.map(c => ({ sha: c.sha, message: c.message })),
      }
    } finally {
      rmSync(tmpIndex, { force: true })
    }
  }

  const updated = setPlanState(owner, planId, 'applied', { appliedAt: Date.now(), commits })!
  return { state: 'applied', plan: updated, commits }
}


interface IndexOpOutcome {
  state: 'ok'
  detail: string
}

export function stageSelection(
  root: string,
  files: string[],
  hunks?: Record<string, string[]>,
): IndexOpOutcome | PlanRefusal {
  if (!isGitRepo(root)) return { state: 'refused', reason: 'not a git repository' }
  if (files.length === 0) return { state: 'refused', reason: 'stage needs files' }
  try {
    for (const file of files) {
      const wanted = hunks?.[file]
      if (!wanted) {
        git(root, ['add', '--', file])
        continue
      }
      const raw = git(root, ['diff', '--no-color', '--unified=3', '--', file])
      const patch = parseRawPatches(raw)[0]
      if (!patch) return { state: 'refused', reason: `'${file}' has no unstaged patch to select hunks from` }
      const chosen = patch.hunks.filter(h => wanted.includes(h.id))
      if (chosen.length !== wanted.length) {
        return { state: 'refused', reason: `hunk id(s) not found for '${file}' — re-inspect hunks (they are content-derived)` }
      }
      const patchText = `${[...patch.headerLines, ...chosen.flatMap(h => [h.header, ...h.raw])].join('\n')}\n`
      execFileSync('git', gitArgs(['apply', '--cached', '--whitespace=nowarn', '-'], root), {
        windowsHide: true,
        cwd: root,
        input: patchText,
        timeout: 30_000,
        env: { ...subprocessEnv() },
      })
    }
    const staged = git(root, ['diff', '--cached', '--name-only']).split('\n').filter(Boolean)
    return { state: 'ok', detail: [`staged: ${staged.join(', ') || '(nothing)'}`, ...gitFilterSkipMessages(root)].join('\n') }
  } catch (err) {
    return { state: 'refused', reason: `stage failed: ${(err as Error).message.slice(0, 200)}` }
  }
}

export function restoreStaged(root: string, files: string[]): IndexOpOutcome | PlanRefusal {
  if (!isGitRepo(root)) return { state: 'refused', reason: 'not a git repository' }
  if (files.length === 0) return { state: 'refused', reason: 'restore needs files' }
  try {
    git(root, ['restore', '--staged', '--', ...files])
    return { state: 'ok', detail: `unstaged (working copy untouched): ${files.join(', ')}` }
  } catch (err) {
    return { state: 'refused', reason: `restore failed: ${(err as Error).message.slice(0, 200)}` }
  }
}

const SIDES_HELD: Record<string, string> = { DD: 'base', AU: 'ours', UD: 'base ours', UA: 'theirs', DU: 'base theirs', AA: 'ours theirs' }

export function resolveConflict(
  owner: OwnerKey,
  root: string,
  path: string,
  resolution: { take: 'ours' | 'theirs' | 'base' | 'both' } | { content: string },
): IndexOpOutcome | PlanRefusal {
  const status = gitStatus(root)
  if ('state' in status) return { state: 'refused', reason: status.note }
  const entry = status.files.find(f => f.path === path && f.kind === 'unmerged')
  if (!entry) return { state: 'refused', reason: `'${path}' is not an unmerged conflict here` }
  if ('take' in resolution && (resolution.take === 'base' || resolution.take === 'both')) {
    const held = SIDES_HELD[`${entry.staged}${entry.unstaged}`]?.split(' ')
    const missing = held && (resolution.take === 'base' ? ['base'] : ['ours', 'theirs']).find(side => !held.includes(side))
    if (missing) return { state: 'refused', reason: `'${path}' has no ${missing} version in this conflict — nothing written` }
  }
  const leased = leaseRefusalFor(root, [path])
  if (leased !== null) return { state: 'refused', reason: `${leased.message} Nothing written` }
  const target = (require('node:path') as typeof import('node:path')).join(root, path)
  try {
    if ('take' in resolution && (resolution.take === 'base' || resolution.take === 'both')) {
      const { closeSync, openSync, readSync, writeSync } = require('node:fs') as typeof import('node:fs')
      const { join, resolve } = require('node:path') as typeof import('node:path')
      const hold = resolve(root, git(root, ['rev-parse', '--git-path', `mercury-resolve-${process.pid}-${Date.now()}`]).trim())
      const sides = (resolution.take === 'base' ? [1] : [2, 3]).map(n => ({ n, file: `${hold}-${n}` }))
      try {
        for (const side of sides) {
          const into = openSync(side.file, 'wx', 0o600)
          try {
            execFileSync('git', gitArgs(['cat-file', '--filters', `--path=${path}`, `:${side.n}:${path}`], root), { windowsHide: true, cwd: root, env: subprocessEnv(), timeout: 30_000, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', into, 'pipe'] })
          } finally {
            closeSync(into)
          }
        }
        let repeated = 0
        const declared = sides.length === 2 ? (git(root, ['check-attr', '-z', 'working-tree-encoding', '--', path]).split('\0')[2] ?? '') : ''
        const width = /32/.test(declared) ? 4 : /16/.test(declared) ? 2 : 0
        if (width) {
          const leads = sides.map(side => {
            const from = openSync(side.file, 'r')
            try {
              const lead = Buffer.alloc(width)
              return lead.subarray(0, readSync(from, lead, 0, width, 0)).toString('hex')
            } finally {
              closeSync(from)
            }
          })
          if (leads[0] === leads[1] && (width === 4 ? ['0000feff', 'fffe0000'] : ['feff', 'fffe']).includes(leads[0]!)) repeated = width
        }
        writeUnderLease([target], () => {
          const out = openSync(target, 'w')
          try {
            const piece = Buffer.allocUnsafe(1 << 20)
            for (const side of sides) {
              const from = openSync(side.file, 'r')
              try {
                if (side.n === 3 && repeated) readSync(from, piece, 0, repeated, null)
                for (let read = readSync(from, piece, 0, piece.length, null); read > 0; read = readSync(from, piece, 0, piece.length, null)) {
                  for (let done = 0; done < read; ) done += writeSync(out, piece, done, read - done)
                }
              } finally {
                closeSync(from)
              }
            }
          } finally {
            closeSync(out)
          }
        })
      } finally {
        for (const side of sides) rmSync(side.file, { force: true })
      }
    } else if ('take' in resolution) {
      const side = resolution.take === 'ours' ? '--ours' : '--theirs'
      writeUnderLease([target], () => git(root, ['checkout', side, '--', path]))
    } else {
      const { writeFileSync } = require('node:fs') as typeof import('node:fs')
      const content = resolution.content
      writeUnderLease([target], () => writeFileSync(target, content))
    }
    git(root, ['add', '--', path])
    const ev = recordCanonicalEvidence({
      owner,
      kind: 'change',
      origin: 'observed',
      claim: `conflict '${path}' resolved (${'take' in resolution ? resolution.take : 'explicit content'}) and staged`,
      refs: [`mercury://git/status`],
    })
    return { state: 'ok', detail: [`resolved '${path}' — staged; evidence mercury://evidence/${ev.id}`, ...gitFilterSkipMessages(root)].join('\n') }
  } catch (err) {
    if (err instanceof LeaseRefusedError) return { state: 'refused', reason: `${err.message} Nothing written` }
    return { state: 'refused', reason: `resolve failed: ${(err as Error).message.slice(0, 200)}` }
  }
}

export function verifyPlan(owner: OwnerKey, root: string, planId: string): string {
  const plan = getPlan(owner, planId)
  if (!plan) return `no plan '${planId}' in this conversation`
  const status = gitStatus(root)
  if ('state' in status) return status.note
  const verification = plan.originalGroups ? '; applicability/tree evidence only; checks recorded, not run' : ''
  if (plan.state === 'applied') {
    const shas = (plan.commits ?? []).map(c => c.sha.slice(0, 8)).join(', ')
    return `${planId} applied — commits: ${shas}; tree digest now ${status.digest} (clean: ${status.clean})${verification}`
  }
  return status.digest === plan.digest
    ? `${planId} [${plan.state}] — the tree still matches the plan digest (${plan.digest}); applicable${verification}`
    : `${planId} [${plan.state}] — the tree DRIFTED (${plan.digest} → ${status.digest}); application would refuse; re-prepare${verification}`
}

export function _resetGitPlanStoreForTesting(): void {
  store.clearAllForShutdown()
}
