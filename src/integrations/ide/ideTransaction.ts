import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import * as path from 'node:path'
import { durableAtomicPublish } from '../../platform/substrate/durablePublish.js'
import { flagEnabled } from '../../platform/substrate/flagRegistry.js'
import { findGitRoot } from '../../platform/git/gitRoot.js'
import type { ToolCheck } from '../../tools/kit/tool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { projectHomeStore } from '../../platform/storage/projectHomeStores.js'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { computeWorkingTreeDigest, unreadChangesOf, workspaceVerifiable } from '../../platform/verification/verificationState.js'
import { findPythonProjectRoot } from './pythonProject.js'

export function ideLoopEnabled(): boolean {
  return flagEnabled('MERCURY_IDE_LOOP')
}


const TX_STEP_KINDS = [
  'profile',
  'diagnose',
  'select',
  'context',
  'propose',
  'preview',
  'apply',
  'stabilize',
  'format',
  'test',
  'build',
  'debug',
  'verify',
] as const

export type TxStepKind = (typeof TX_STEP_KINDS)[number]
export type TxStepOutcome = 'ok' | 'failed' | 'indeterminate' | 'info'
type TxVerdict = 'open' | 'completed' | 'failed' | 'abandoned'

interface TxStepAuto {
  toolUseId: string
  lane?: string
}

export interface TxReplay {
  command: string
  dir: string
  tool: string
}

export interface TxContribution {
  lane: string
  paths: string[]
  checks: TxReplay[]
}

export interface TxCheck {
  dir: string
  tree: string | null
  startedAt?: number
  command?: string
  scope?: string
  tool?: string
  problem?: string
  covered?: string[]
  tests?: ToolCheck['tests']
  gate?: { id: string; minRuns: number }
}

export interface TxStep {
  kind: TxStepKind
  at: number
  summary: string
  refs: string[]
  outcome: TxStepOutcome
  auto?: TxStepAuto
  check?: TxCheck
  paths?: string[]
  adopted?: TxContribution
}

export interface TxRecord {
  _v: 1
  id: string
  intent: string
  owner: OwnerKey
  projectRoot: string
  verdict: TxVerdict
  steps: TxStep[]
  outstanding?: TxStep[]
  contributors?: TxContribution[]
  unresolved: string[]
  openedAt: number
  finishedAt?: number
  elided?: number
}

export interface TxListRow {
  id: string
  intent: string
  verdict: TxVerdict
  openedAt: number
}


const STORE_SEGMENT = 'ide-transactions'
const RECORD_PREFIX = 'tx-'
const POINTER_FILE = 'latest.json'
const STEP_CAP = 100
const SUMMARY_MAX = 300
const LIST_MAX = 50
const INTENT_ROW_MAX = 120
const RECEIPT_REF_PREFIX = 'mercury://receipt'
const ID_PATTERN = /^[a-z][a-z0-9-]{2,79}$/

function isRecordId(id: string): boolean {
  return id !== 'latest' && ID_PATTERN.test(id)
}


const rootMemo = new Map<string, string>()
const ROOT_MEMO_CAP = 256

function projectMarkerRoot(from: string): string {
  const python = findPythonProjectRoot(from)
  if (python.markers.length) return python.root
  for (let dir = python.root; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (['package.json', 'go.mod', 'Cargo.toml', 'CMakeLists.txt'].some(file => existsSync(path.join(dir, file)))) return dir
  }
  return python.root
}

export function resolveRoot(from?: string): string {
  const key = from ?? getCwd()
  const memoized = rootMemo.get(key)
  if (memoized !== undefined) return memoized
  const root = findGitRoot(key) ?? projectMarkerRoot(key)
  if (rootMemo.size >= ROOT_MEMO_CAP) rootMemo.clear()
  rootMemo.set(key, root)
  return root
}

function storeDir(root: string): string {
  return projectHomeStore(root, STORE_SEGMENT)
}


const KIND_SET: ReadonlySet<string> = new Set(TX_STEP_KINDS)
const OUTCOME_SET: ReadonlySet<string> = new Set(['ok', 'failed', 'indeterminate', 'info'])
const VERDICT_SET: ReadonlySet<string> = new Set(['open', 'completed', 'failed', 'abandoned'])

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(s => typeof s === 'string')
}

function decodeCheck(raw: unknown): TxCheck | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const c = raw as Record<string, unknown>
  if (typeof c.dir !== 'string' || (c.tree !== null && typeof c.tree !== 'string')) return undefined
  const g = c.gate as Record<string, unknown> | null | undefined
  const gate =
    g !== null && typeof g === 'object' && typeof g.id === 'string' && typeof g.minRuns === 'number' && Number.isSafeInteger(g.minRuns) && g.minRuns > 1
      ? { id: g.id, minRuns: g.minRuns }
      : undefined
  const t = c.tests as Record<string, unknown> | undefined
  if (c.tests !== undefined && (!t || typeof t.framework !== 'string' || typeof t.all !== 'boolean' || typeof t.complete !== 'boolean' || !strings(t.passed) || !strings(t.failed))) throw new Error('invalid transaction test coverage')
  return {
    dir: c.dir, tree: c.tree, ...(gate ? { gate } : {}),
    ...(typeof c.command === 'string' ? { command: c.command } : {}),
    ...(typeof c.tool === 'string' ? { tool: c.tool } : {}),
    ...(strings(c.covered) ? { covered: c.covered } : {}),
    ...(typeof c.problem === 'string' ? { problem: c.problem } : {}),
    ...(typeof c.scope === 'string' ? { scope: c.scope } : {}),
    ...(typeof c.startedAt === 'number' ? { startedAt: c.startedAt } : {}),
    ...(t ? { tests: t as ToolCheck['tests'] } : {}),
  }
}

function decodeStep(raw: unknown): TxStep | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const s = raw as Record<string, unknown>
  if (typeof s.kind !== 'string' || !KIND_SET.has(s.kind)) return null
  if (typeof s.summary !== 'string') return null
  const a = s.auto as Record<string, unknown> | undefined
  const auto = a && typeof a.toolUseId === 'string'
    ? { toolUseId: a.toolUseId, ...(typeof a.lane === 'string' ? { lane: a.lane } : {}) }
    : undefined
  const check = decodeCheck(s.check)
  return {
    kind: s.kind as TxStepKind,
    at: typeof s.at === 'number' ? s.at : 0,
    summary: s.summary,
    refs: Array.isArray(s.refs) ? s.refs.filter((r): r is string => typeof r === 'string') : [],
    outcome:
      typeof s.outcome === 'string' && OUTCOME_SET.has(s.outcome)
        ? (s.outcome as TxStepOutcome)
        : 'info',
    ...(auto ? { auto } : {}),
    ...(check ? { check } : {}),
    ...(strings(s.paths) ? { paths: s.paths } : {}),
  }
}

function decodeRecord(raw: unknown): TxRecord | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || typeof r.intent !== 'string') return null
  if (typeof r.verdict !== 'string' || !VERDICT_SET.has(r.verdict)) return null
  if (!Array.isArray(r.steps)) return null
  const steps: TxStep[] = []
  for (const s of r.steps) {
    const step = decodeStep(s)
    if (step === null) return null
    steps.push(step)
  }
  const contributors: TxContribution[] = []
  if (r.contributors !== undefined) {
    if (!Array.isArray(r.contributors)) return null
    for (const lane of r.contributors) {
      if (!lane || typeof lane.lane !== 'string' || !strings(lane.paths) || !Array.isArray(lane.checks) || lane.checks.some((check: TxReplay) => !check || typeof check.command !== 'string' || typeof check.tool !== 'string' || typeof check.dir !== 'string')) return null
      contributors.push(lane)
    }
  }
  const outstanding: TxStep[] = []
  if (r.outstanding !== undefined) {
    if (!Array.isArray(r.outstanding)) return null
    for (const row of r.outstanding) {
      const failure = decodeStep(row)
      if (!failure || !isCheckKind(failure.kind)) return null
      outstanding.push(failure)
    }
  } else if (r.verdict === 'open') {
    const latest = steps.findLast(isCheckStep)
    if (latest?.outcome === 'failed') outstanding.push(latest)
  }
  return {
    _v: 1,
    id: r.id,
    outstanding, contributors,
    intent: r.intent,
    owner: String(r.owner ?? '') as OwnerKey,
    projectRoot: typeof r.projectRoot === 'string' ? r.projectRoot : '',
    verdict: r.verdict as TxVerdict,
    steps,
    unresolved: Array.isArray(r.unresolved)
      ? r.unresolved.filter((u): u is string => typeof u === 'string')
      : [],
    openedAt: typeof r.openedAt === 'number' ? r.openedAt : 0,
    ...(typeof r.finishedAt === 'number' ? { finishedAt: r.finishedAt } : {}),
    ...(typeof r.elided === 'number' && Number.isSafeInteger(r.elided) && r.elided > 0 ? { elided: r.elided } : {}),
  }
}

function readRecordFile(dir: string, file: string, root: string): TxRecord | null {
  const filePath = path.join(dir, file)
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`corrupt transaction record ${filePath}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  const record = decodeRecord(parsed)
  if (record === null) {
    throw new Error(`corrupt transaction record ${filePath}: invalid schema`)
  }
  if (record.projectRoot === '') record.projectRoot = root
  return record
}


export function getTransaction(id: string, from?: string): TxRecord | null {
  if (!isRecordId(id)) return null
  const root = resolveRoot(from)
  return readRecordFile(storeDir(root), `${id}.json`, root)
}

export function latestTransaction(from?: string): TxRecord | null {
  const root = resolveRoot(from)
  return readRecordFile(storeDir(root), POINTER_FILE, root)
}

export function listTransactions(from?: string): TxListRow[] {
  const root = resolveRoot(from)
  const dir = storeDir(root)
  let files: string[]
  try {
    files = readdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    throw error
  }
  const rows: TxListRow[] = []
  for (const file of files) {
    if (!file.endsWith('.json') || file === POINTER_FILE) continue
    if (!isRecordId(file.slice(0, -'.json'.length))) continue
    const record = readRecordFile(dir, file, root)
    if (record === null) continue
    rows.push({
      id: record.id,
      intent: record.intent.slice(0, INTENT_ROW_MAX),
      verdict: record.verdict,
      openedAt: record.openedAt,
    })
  }
  rows.sort((a, b) => b.openedAt - a.openedAt)
  return rows.slice(0, LIST_MAX)
}


const openIndex = new Map<string, string | null>()

export function openTransactionIdFor(from?: string): string | null {
  const root = resolveRoot(from)
  const seeded = openIndex.get(root)
  if (seeded !== undefined) return seeded
  const latest = latestTransaction(root)
  const id = latest !== null && latest.verdict === 'open' ? latest.id : null
  openIndex.set(root, id)
  return id
}


async function persist(record: TxRecord, root: string): Promise<void> {
  const dir = storeDir(root)
  const body = JSON.stringify(record, null, 2) + '\n'
  await durableAtomicPublish(path.join(dir, `${record.id}.json`), body)
  await durableAtomicPublish(path.join(dir, POINTER_FILE), body)
}


export interface OpenTransactionOptions {
  owner: OwnerKey
  intent: string
  from?: string
  steps?: TxStep[]
  outstanding?: TxStep[]
  contributors?: TxContribution[]
  elided?: number
}

export async function openTransaction(opts: OpenTransactionOptions): Promise<TxRecord> {
  const root = resolveRoot(opts.from)
  const now = Date.now()
  const record: TxRecord = {
    _v: 1,
    id: `${RECORD_PREFIX}${now}-${randomBytes(3).toString('hex')}`,
    intent: opts.intent,
    owner: opts.owner,
    projectRoot: root,
    verdict: 'open',
    steps: (opts.steps ?? []).slice(-STEP_CAP),
    outstanding: opts.outstanding ?? [],
    contributors: opts.contributors ?? [],
    unresolved: [],
    openedAt: now,
    ...((opts.elided ?? 0) + Math.max(0, (opts.steps?.length ?? 0) - STEP_CAP) > 0
      ? { elided: (opts.elided ?? 0) + Math.max(0, (opts.steps?.length ?? 0) - STEP_CAP) }
      : {}),
  }
  await persist(record, root)
  openIndex.set(root, record.id)
  return record
}


export interface NoteStepOptions {
  id: string
  owner: OwnerKey
  kind: TxStepKind
  summary: string
  at?: number
  refs?: string[]
  outcome: TxStepOutcome
  from?: string
  auto?: TxStepAuto
  check?: TxCheck
  paths?: string[]
  adopted?: TxContribution
  getAppState?: () => unknown
}

export type NoteStepResult =
  | { state: 'ok'; record: TxRecord }
  | { state: 'refused'; reason: string }

export async function noteStep(opts: NoteStepOptions): Promise<NoteStepResult> {
  const root = resolveRoot(opts.from)
  const record = getTransaction(opts.id, root)
  if (record === null) {
    return { state: 'refused', reason: `no transaction ${opts.id}` }
  }
  if (record.verdict !== 'open') {
    return {
      state: 'refused',
      reason: `transaction ${opts.id} is ${record.verdict} — open a new transaction to keep working`,
    }
  }
  if (opts.auto !== undefined) {
    const toolUseId = opts.auto.toolUseId
    const already = record.steps.some(
      s => s.kind === opts.kind && s.auto !== undefined && s.auto.toolUseId === toolUseId && s.auto.lane === opts.auto?.lane,
    )
    if (already) return { state: 'ok', record }
  }
  const refs = opts.refs ?? []
  if (refs.length > 0) {
    const { resolveResource } = await import('../resources/registry.js')
    const cwd = opts.from ?? getCwd()
    for (const ref of refs) {
      const resolved = await resolveResource(ref, {
        owner: opts.owner,
        cwd,
        ...(opts.getAppState ? { getAppState: opts.getAppState } : {}),
      })
      if (resolved.state !== 'ok') {
        const note = resolved.note ? ` — ${resolved.note.slice(0, 160)}` : ''
        return {
          state: 'refused',
          reason: `evidence ref ${ref} does not resolve (${resolved.state}${note}); every ref must resolve at note time`,
        }
      }
    }
  }
  appendTransactionStep(record, {
    kind: opts.kind,
    at: opts.at ?? Date.now(),
    ...(opts.adopted ? { adopted: opts.adopted } : {}),
    ...(opts.paths ? { paths: opts.paths } : {}),
    summary: opts.summary.slice(0, SUMMARY_MAX),
    refs,
    outcome: opts.outcome,
    ...(opts.auto !== undefined ? { auto: opts.auto } : {}),
    ...(opts.check !== undefined ? { check: opts.check } : {}),
  })
  await persist(record, root)
  return { state: 'ok', record }
}


export function appendTransactionStep(record: Pick<TxRecord, 'steps' | 'elided' | 'outstanding' | 'contributors' | 'projectRoot'>, step: TxStep): boolean {
  if (step.auto && record.steps.some(row => row.kind === step.kind && row.auto?.toolUseId === step.auto!.toolUseId && row.auto?.lane === step.auto?.lane)) return false
  const lane = step.adopted?.lane ?? step.auto?.lane
  if (lane && lane !== 'main' && (step.outcome === 'ok' || step.adopted)) {
    const contributors = record.contributors ??= []
    let member = contributors.find(c => c.lane === lane)
    if (!member) {
      member = { lane, paths: [], checks: [] }
      contributors.push(member)
    }
    const paths = step.adopted?.paths ?? (step.kind === 'apply' ? step.paths : undefined)
    if (paths) member.paths = [...new Set([...member.paths, ...paths])]
    const next = [...(step.adopted?.checks ?? [])]
    if (step.check?.command && step.check.tool) {
      const { tool, command, dir, tests } = step.check
      const selected = tool === 'Test' ? tests?.selections : undefined
      for (const replay of selected ?? [command]) next.push({ tool, command: replay, dir: path.relative(record.projectRoot, dir) })
    }
    for (const check of next) if (!member.checks.some(c => c.dir === check.dir && c.command === check.command && c.tool === check.tool)) member.checks.push(check)
  }
  record.steps.push(step)
  updateFailures(record, step)
  if (step.check?.tests || step.adopted) {
    const kept = { ...step }
    delete kept.adopted
    if (kept.check?.tests) {
      kept.check = { ...kept.check }
      delete kept.check.tests
    }
    record.steps[record.steps.length - 1] = kept
  }
  const dropped = Math.max(0, record.steps.length - STEP_CAP)
  if (dropped) {
    const keep = lastLandedChangeIndex(record.steps)
    record.steps.splice(keep === 0 ? 1 : 0, dropped)
    record.elided = (record.elided ?? 0) + dropped
  }
  return true
}

export function lastLandedChangeIndex(steps: readonly TxStep[]): number {
  return steps.findLastIndex(step => step.kind === 'apply' && step.outcome === 'ok')
}

export function isCheckKind(kind: TxStepKind): boolean {
  return kind === 'test' || kind === 'build' || kind === 'verify'
}

export function isCheckStep(step: TxStep): boolean {
  return isCheckKind(step.kind) && (step.outcome === 'ok' || step.outcome === 'failed')
}

function shortStep(step: TxStep): string {
  const text = step.summary.replace(/^\[auto\] /, '').split(' — ')[0] ?? ''
  return text.length > 100 ? `${text.slice(0, 99)}…` : text
}

function stepsSinceLastChange(record: TxRecord): TxStep[] {
  return record.steps.slice(lastLandedChangeIndex(record.steps) + 1)
}

export function newestCheckSinceLastChange(record: TxRecord): TxStep | undefined {
  return stepsSinceLastChange(record).findLast(isCheckStep)
}

function greenRunsOf(gateId: string, after: readonly TxStep[]): number {
  let runs = 0
  for (let i = after.length - 1; i >= 0; i--) {
    const step = after[i]!
    if (step.check?.gate?.id !== gateId) continue
    if (step.outcome !== 'ok') break
    runs++
  }
  return runs
}

function evidenceGapOf(check: TxStep, after: readonly TxStep[]): string | null {
  if (check.outcome === 'failed') {
    return `the newest check since the last change failed (${shortStep(check)}) — fix the cause and run it again, or finish with verdict "failed"`
  }
  const evidence = check.check
  if (evidence === undefined) {
    return `the newest check since the last change (${shortStep(check)}) was recorded by an older build, which kept no evidence with it — run it again`
  }
  if (evidence.gate !== undefined) {
    const runs = greenRunsOf(evidence.gate.id, after)
    if (runs < evidence.gate.minRuns) {
      return `the newest check since the last change is run ${runs} of the ${evidence.gate.minRuns} green runs its gate ${evidence.gate.id} asks for (${shortStep(check)}) — run it again`
    }
  }
  if (evidence.tree !== null) {
    const now = computeWorkingTreeDigest(evidence.dir, { fresh: true })
    if (now !== null && now !== evidence.tree) {
      return `the files changed after the newest check ran (${shortStep(check)}), by something this record did not see — run the check again`
    }
  }
  return null
}

function containsCases(passed: readonly string[], required: readonly string[]): boolean {
  const available = new Map<string, number>()
  for (const id of passed) available.set(id, (available.get(id) ?? 0) + 1)
  for (const id of required) {
    const n = available.get(id) ?? 0
    if (!n) return false
    available.set(id, n - 1)
  }
  return true
}

function covers(failure: TxStep, pass: TxStep): boolean {
  const prior = failure.check
  const next = pass.check
  if (prior?.command === undefined) return true
  if (!next || prior.dir !== next.dir || prior.scope !== next.scope || failure.kind !== pass.kind) return false
  if (prior.gate && (prior.gate.id !== next.gate?.id || prior.gate.minRuns > next.gate.minRuns)) return false
  if (next.scope?.startsWith('fold:') && next.covered?.includes(prior.command)) return true
  const tests = prior.tests
  const green = next.tests
  if (!tests || !green) return !tests && prior.command === next.command
  if (tests.framework !== green.framework || green.failed.length || !containsCases(green.passed, tests.failed)) return false
  const namesOnly = tests.framework === 'cargo'
  if (!green.all && (tests.all || (namesOnly && prior.command !== next.command))) return false
  if (!tests.complete || tests.failed.length === 0) return prior.command === next.command
  if (!green.complete) return false
  return containsCases(green.passed, [...tests.passed, ...tests.failed])
}

function updateFailures(record: Pick<TxRecord, 'steps' | 'outstanding'>, step: TxStep): void {
  if (!isCheckKind(step.kind)) return
  const failures = record.outstanding ?? []
  if (step.outcome === 'failed' || step.outcome === 'indeterminate') {
    const same = failures.findIndex(f => f.kind === step.kind && f.check?.command === step.check?.command && f.check?.dir === step.check?.dir && f.check?.scope === step.check?.scope && JSON.stringify(f.check?.tests) === JSON.stringify(step.check?.tests))
    if (same >= 0) failures[same] = step
    else failures.push(step)
    record.outstanding = failures
    return
  }
  if (!failures.length || step.outcome !== 'ok' || !step.check) return
  const last = lastLandedChangeIndex(record.steps)
  const start = step.check.startedAt ?? step.at
  if (last >= 0 && start < record.steps[last]!.at) return
  if (evidenceGapOf(step, record.steps.slice(last + 1)) !== null) return
  record.outstanding = failures.filter(failure => start < failure.at || !covers(failure, step))
}

export function outstandingWords(record: TxRecord): string[] {
  return (record.outstanding ?? []).map(step => {
    const check = step.check
    if (check?.problem) return check.problem
    if (check?.command === undefined) return `The check failed (${shortStep(step)}) — run it again.`
    const dir = check.dir !== record.projectRoot ? ` in ${path.relative(record.projectRoot, check.dir) || '.'}` : ''
    const label = step.outcome === 'indeterminate' ? 'incomplete' : 'failed'
    const failed = check.tests?.failed ?? []
    const who = failed.length ? ` (${failed.join(', ')})` : ''
    const how = `${check.command}${dir}`
    const again = check.tests?.complete && failed.length ? 'rerun this selection or a suite covering it' : 'the same command must pass'
    return `${label}${who}: ${how} — ${again}`
  })
}

function unreadWords(record: TxRecord): string {
  const spell = (span: { start: number; end: number }): string => (span.start === span.end ? `${span.start}` : `${span.start}-${span.end}`)
  const rows = unreadChangesOf(record.owner).map(({ path: file, missing }) => {
    const local = path.relative(record.projectRoot, file)
    const name = local.startsWith('..') || path.isAbsolute(local) ? file : local
    return missing === null ? name : `${name} lines ${missing.slice(0, 4).map(spell).join(', ')}${missing.length > 4 ? ', …' : ''}`
  })
  return rows.length === 0 ? '' : `; not read back since it changed: ${rows.slice(0, 5).join('; ')}${rows.length > 5 ? `; and ${rows.length - 5} more` : ''}`
}

export function completionGapsFor(record: TxRecord): string[] {
  const last = lastLandedChangeIndex(record.steps)
  if (last === -1) {
    return [...outstandingWords(record), 'no change has landed on this record — finish it with verdict "abandoned"; the next change starts a new record']
  }
  const anchor = record.steps[last]!
  const after = stepsSinceLastChange(record)
  const gaps = outstandingWords(record)
  if (!anchor.refs.some(ref => ref.startsWith(`${RECEIPT_REF_PREFIX}/`))) {
    gaps.push('the last change carries no mercury://receipt ref (a record from an older build) — finish it with verdict "abandoned"; the next change starts a new record')
  }
  const contributors = (record.contributors ?? []).filter(c => c.paths.length)
  if (contributors.length > 1 && contributors.some(c => c.checks.length) && !after.some(step => step.outcome === 'ok' && (step.check?.scope === 'combined' || step.check?.scope?.startsWith('fold:')))) {
    gaps.push('run finish with verdict "completed" to check the contributors together')
  }
  const check = after.findLast(isCheckStep)
  if (!check) {
    const next = workspaceVerifiable(record.projectRoot, record.owner)
      ? "run the project's tests or build through Bash or Test; the result is recorded here by itself"
      : `Mercury finds no test or build setup here, so read each changed file back in full (Read without offset or limit, and the rest of a file too long for one Read), or run a check through Bash or Test; either is recorded here by itself${unreadWords(record)}`
    gaps.push(`no check has run since the last change (${shortStep(anchor)}) — ${next}`)
  } else {
    const gap = evidenceGapOf(check, after)
    if (gap !== null) gaps.push(gap)
  }
  const failed = after.find(step => step.kind === 'apply' && (step.outcome === 'failed' || step.outcome === 'indeterminate'))
  if (failed) {
    gaps.push(`a change after the last landed one ended ${failed.outcome} (${shortStep(failed)}) — re-read the file, then redo or undo that change`)
  }
  return gaps
}


export interface FinishTransactionOptions {
  id: string
  owner: OwnerKey
  verdict: Exclude<TxVerdict, 'open'>
  unresolved?: string[]
  from?: string
}

export type FinishTransactionResult =
  | { state: 'ok'; record: TxRecord }
  | { state: 'refused'; reason: string; missing: string[] }

export async function finishTransaction(
  opts: FinishTransactionOptions,
): Promise<FinishTransactionResult> {
  const root = resolveRoot(opts.from)
  const record = getTransaction(opts.id, root)
  if (record === null) {
    return { state: 'refused', reason: `no transaction ${opts.id}`, missing: [] }
  }
  if (record.verdict !== 'open') {
    return {
      state: 'refused',
      reason: `transaction ${opts.id} already finished as ${record.verdict}`,
      missing: [],
    }
  }
  if (opts.verdict === 'completed') {
    const missing = completionGapsFor(record)
    if (missing.length > 0) {
      return {
        state: 'refused',
        reason: `completion refused — ${missing.length} missing leg(s): ${missing.join('; ')}`,
        missing,
      }
    }
  }
  if (opts.verdict !== 'completed') record.unresolved.push(...outstandingWords(record))
  if (opts.unresolved !== undefined && opts.unresolved.length > 0) {
    record.unresolved.push(...opts.unresolved)
  }
  record.verdict = opts.verdict
  record.finishedAt = Date.now()
  await persist(record, root)
  openIndex.set(root, null)
  const { clearTxJournal } = await import('./txAutoCapture.js')
  clearTxJournal(root)
  return { state: 'ok', record }
}
