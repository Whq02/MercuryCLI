import { isAbsolute, relative, resolve, sep } from 'node:path'
import { isEnvDefinedFalsy } from '../../platform/environment/envUtils.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { MERCURY_PROJECT_DIR } from '../../platform/settings/projectConfig.js'
import type { ToolEffect } from '../../tools/kit/tool.js'
import { receiptsFor } from '../../tools/engines/change-transaction/receipts.js'
import { isReceiptShaped } from '../../tools/engines/change-transaction/contracts.js'
import { subscribeToolTerminal, type ToolTerminalEvent } from '../../engine/run-owner/effectObserver.js'
import { parseOwnerKey, type OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { computeWorkingTreeDigest, subscribeEvidenceRecorded } from '../../platform/verification/verificationState.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import {
  appendTransactionStep, ideLoopEnabled, isCheckKind, noteStep, openTransaction, openTransactionIdFor,
  resolveRoot, getTransaction, outstandingWords, type TxRecord, type TxStep, type TxStepKind, type TxStepOutcome,
} from './ideTransaction.js'

export function txAutoCaptureEnabled(): boolean {
  return ideLoopEnabled() && !isEnvDefinedFalsy(flagEnv('MERCURY_TX_AUTOCAPTURE'))
}

function classifyEffectStep(effect: ToolEffect): TxStepKind | null {
  if (effect.operation === 'git.stage') return null
  if (effect.operation === 'git.commit') return 'verify'
  if (isReceiptShaped(effect)) return 'apply'
  switch (effect.operation) {
    case 'test.run':
    case 'test.rerunFailed':
    case 'launch.test': return 'test'
    case 'launch.build': return 'build'
    case 'journey.run': return 'verify'
    case 'test.debug': return 'debug'
    default: return effect.operation.startsWith('debug.') ? 'debug' : null
  }
}

function outcomeOf(kind: TxStepKind, effect: ToolEffect, ok: boolean): TxStepOutcome {
  if (!ok || effect.outcome === 'failed' || effect.check?.verdict === 'failed') return 'failed'
  if (effect.outcome === 'indeterminate') return 'indeterminate'
  if (effect.outcome === 'no-change') return 'info'
  if (isCheckKind(kind)) return effect.check?.verdict === 'passed' ? 'ok' : 'info'
  return 'ok'
}

const chains = new Map<string, Promise<unknown>>()
const reminders = new Map<string, string>()

export async function takeFailureReminder(from: string): Promise<string | undefined> {
  if (!txAutoCaptureEnabled() || (!reminders.size && !chains.size)) return undefined
  const root = resolveRoot(from)
  await chains.get(root)?.catch(() => undefined)
  const pending = reminders.get(root)
  reminders.delete(root)
  return pending
}

const journals = new Map<string, { record: TxRecord; paths: Set<string> }>()

export function inTxCaptureLane<T>(from: string, work: () => Promise<T>): Promise<T> {
  const root = resolveRoot(from)
  const previous = chains.get(root) ?? Promise.resolve()
  const turn = previous.then(work, work)
  chains.set(root, turn)
  const release = () => { if (chains.get(root) === turn) chains.delete(root) }
  void turn.then(release, release)
  return turn
}

function enqueue(root: string, work: () => Promise<void>): void {
  void inTxCaptureLane(root, work).catch(err => {
    logForDebugging(`txAutoCapture: ${err instanceof Error ? err.message : String(err)}`)
  })
}

export function txJournalFor(from: string): TxRecord | null {
  return journals.get(resolveRoot(from))?.record ?? null
}

export function currentTx(from: string): TxRecord | null {
  const id = openTransactionIdFor(from)
  return id ? getTransaction(id, from) : txJournalFor(from)
}

export function clearTxJournal(from: string): void {
  journals.delete(resolveRoot(from))
  reminders.delete(resolveRoot(from))
}

export async function saveTxJournal(from: string, owner: OwnerKey): Promise<TxRecord | null> {
  const root = resolveRoot(from)
  const journal = journals.get(root)
  if (!journal) return null
  const record = await openTransaction({ owner, intent: journal.record.intent, from: root,
    steps: journal.record.steps, contributors: journal.record.contributors, outstanding: journal.record.outstanding, elided: journal.record.elided })
  journals.delete(root)
  return record
}

export async function captureStep(root: string, owner: OwnerKey, step: TxStep, paths: string[] = []): Promise<void> {
  if (step.auto) step.auto.lane = parseOwnerKey(owner).lane
  if (paths.length) step.paths = paths
  const record = await captureIntoRecord(root, owner, step, paths)
  if (!record || !isCheckKind(step.kind)) return
  const failed = record.outstanding ?? []
  if (!failed.length) reminders.delete(root)
  else if (step.outcome === 'failed' || step.outcome === 'indeterminate' || reminders.has(root)) {
    const first = outstandingWords(record)[0]!.replace(/\s+/g, ' ').slice(0, 200)
    reminders.set(root, `Transaction: ${failed.length} outstanding — ${first}.`)
  }
}

async function captureIntoRecord(root: string, owner: OwnerKey, step: TxStep, paths: string[]): Promise<TxRecord | undefined> {
  const id = openTransactionIdFor(root)
  if (id) {
    const noted = await noteStep({ id, owner, from: root, ...step })
    if (noted.state === 'ok') return noted.record
    logForDebugging(`txAutoCapture: note refused (${noted.reason})`)
    return
  }
  let journal = journals.get(root)
  if (!journal) {
    if ((step.kind !== 'apply' || step.outcome !== 'ok') && !step.check?.scope?.startsWith('fold:')) return
    journal = { record: { _v: 1, id: '', intent: '', owner, projectRoot: root, verdict: 'open',
      steps: [], unresolved: [], openedAt: step.at }, paths: new Set() }
    journals.set(root, journal)
  }
  if (!appendTransactionStep(journal.record, step)) return
  if (step.kind === 'apply' && step.outcome === 'ok') for (const path of paths) journal.paths.add(path)
  const files = [...journal.paths]
  const landed = journal.record.steps.filter(row => row.kind === 'apply' && row.outcome === 'ok').length
  journal.record.intent = `auto: ${landed} change(s) in ${files.length} file(s) — ${files.slice(0, 3).join(', ')}${files.length > 3 ? ', …' : ''}`.slice(0, 120)
  if (journal.record.outstanding?.length || journal.record.contributors?.some(member => member.paths.length)) return (await saveTxJournal(root, owner)) ?? undefined
  return journal.record
}

function relativeInRoot(root: string, cwd: string, file: string): string | null {
  const local = relative(root, resolve(cwd, file))
  if (isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) return null
  if (local.split(sep)[0] === MERCURY_PROJECT_DIR) return null
  return local || '.'
}

function onTerminal(event: ToolTerminalEvent): void {
  if (!txAutoCaptureEnabled() || !event.effect || !event.toolUseId) return
  const effect = event.effect
  const kind = classifyEffectStep(effect)
  if (!kind) return
  const ran = isCheckKind(kind) && effect.operation !== 'git.commit' ? effect.check : undefined
  const root = resolveRoot(ran?.dir ?? event.cwd)
  const receipt = [...receiptsFor(event.owner)].reverse().find(row => row.toolUseId === event.toolUseId)
  const targets = [...(receipt?.intent.targetPaths ?? []), ...effect.changedPaths]
  if (targets.length && !targets.some(file => relativeInRoot(root, event.cwd, file) !== null)) return
  const paths = [...new Set(effect.changedPaths.map(file => relativeInRoot(root, event.cwd, file)).filter((file): file is string => file !== null))]
  let outcome = outcomeOf(kind, effect, event.ok)
  if (effect.operation === 'git.commit') outcome = 'info'
  if (kind === 'apply' && outcome === 'ok' && !paths.length) outcome = 'info'
  if (kind === 'apply' && outcome === 'ok' && !receipt) return
  const refs = kind === 'apply' && receipt ? [`mercury://receipt/${receipt.id}`] : []
  const listed = paths.length ? `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ', …' : ''}` : '(no file written)'
  const summary = kind === 'apply'
    ? `[auto] ${effect.operation}: ${listed} — ${effect.evidence}`
    : `[auto] ${effect.operation}: ${effect.evidence}`
  const dir = ran?.dir ?? event.cwd
  const checked = ran || (isCheckKind(kind) && (outcome === 'failed' || outcome === 'indeterminate'))
  const step: TxStep = {
    kind, outcome, refs, summary: summary.slice(0, 300), at: effect.completedAt, auto: { toolUseId: event.toolUseId },
    ...(checked ? { check: {
      dir, tree: computeWorkingTreeDigest(dir, { fresh: true }), startedAt: effect.startedAt,
      scope: event.toolName === 'Test' ? 'Test' : effect.operation, tool: event.toolName,
      command: `${event.toolName} ${JSON.stringify(event.input)}`,
      ...(ran?.tests ? { tests: ran.tests } : {}),
    } } : {}),
  }
  enqueue(root, () => captureStep(root, event.owner, step, paths))
}

let evidenceSequence = 0
let installed = false
function installTxAutoCapture(): void {
  if (installed) return
  installed = true
  subscribeToolTerminal(onTerminal)
  subscribeEvidenceRecorded((owner, record, cwd) => {
    if (!txAutoCaptureEnabled()) return
    const root = resolveRoot(cwd)
    const kind = record.scope === 'test' || record.scope === 'suite' ? 'test' : record.scope === 'build' ? 'build' : 'verify'
    const gate = record.gateId !== undefined && record.minRuns !== undefined && record.minRuns > 1 ? { id: record.gateId, minRuns: record.minRuns } : undefined
    const step: TxStep = {
      kind, outcome: record.ok ? 'ok' : 'failed', refs: [], at: record.ranAt,
      summary: `[auto] ${record.scope}: ${record.scope === 'read-back' ? record.coverage : record.command.slice(0, 160)} — ${record.ok ? 'green' : 'RED'}`.slice(0, 300),
      auto: { toolUseId: `evidence:${record.ranAt}:${record.seq}:${++evidenceSequence}` },
      check: {
        dir: cwd, tree: record.treeDigest, scope: record.scope, command: record.command,
        ...(record.scope === 'read-back' ? {} : { tool: 'Bash' }),
        ...(record.startedAt !== undefined ? { startedAt: record.startedAt } : {}), ...(gate ? { gate } : {}),
      },
    }
    enqueue(root, () => captureStep(root, owner, step))
  })
}
installTxAutoCapture()
