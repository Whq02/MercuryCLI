import type { ToolCall, ToolChecks, ToolUseContext } from '../kit/tool.js'
import {
  completionGapsFor, finishTransaction, getTransaction, isCheckKind, isCheckStep, lastLandedChangeIndex,
  latestTransaction, outstandingWords, newestCheckSinceLastChange, openTransactionIdFor, type TxRecord, type TxStep,
} from '../../integrations/ide/ideTransaction.js'
import { clearTxJournal, inTxCaptureLane, saveTxJournal, txJournalFor } from '../../integrations/ide/txAutoCapture.js'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { getCwd } from '../../platform/files/cwd.js'
import type { Input, Output } from './TransactionTool.js'
import { type PermissionDecision } from '../../permissions/rules/permissionResult.js'
import { checkUncPathPermission } from '../../permissions/rules/filesystem.js'

function refLine(id: string): string {
  return `mercury://ide/transaction/${id}`
}

function stepText(step: TxStep): string {
  return step.auto ? step.summary.replace(/^\[auto\] /, '') : `${step.kind} — ${step.summary}`
}

async function describeRecord(record: TxRecord, owner: OwnerKey, context: ToolUseContext): Promise<string> {
  const changes = record.steps.filter(step => step.kind === 'apply')
  const landed = changes.filter(step => step.outcome === 'ok').length
  const checks = record.steps.filter(isCheckStep)
  const manual = record.steps.filter(step => !step.auto).length
  const outstanding = record.verdict === 'open' ? outstandingWords(record) : []
  const lines = [
    ...(outstanding.length ? ['Outstanding checks:', ...outstanding.map(row => `  - ${row}`)] : []),
    `${record.id || 'unsaved record'} [${record.verdict}] ${record.intent}`,
    `root ${record.projectRoot} · ${landed} change(s) · ${checks.length} check(s) · ${record.steps.length} step(s), ${manual ? `${manual} of them noted by hand on an older build` : 'recorded automatically'}${record.elided ? ` · ${record.elided} earlier step(s) dropped` : ''}`,
    'Changes (newest last):',
  ]
  const { resolveResource } = await import('../../integrations/resources/registry.js')
  for (const step of changes.slice(-8)) {
    const refs = step.refs.filter(ref => ref.startsWith('mercury://receipt/'))
    let stale = false
    for (const ref of refs) {
      const resolved = await resolveResource(ref, { owner, cwd: record.projectRoot, getAppState: context.getAppState })
      if (resolved.state !== 'ok') stale = true
    }
    lines.push(`  [${step.outcome}] ${stepText(step)}${refs.length ? ` (${refs.join(', ')})` : ''}${stale ? ' — receipt not visible here (earlier process or another agent): re-read before relying on it' : ''}`)
  }
  if (changes.length > 8) lines.push(`  … ${changes.length - 8} earlier change(s) not shown`)
  const last = lastLandedChangeIndex(record.steps)
  lines.push(last < 0 ? 'Checks:' : 'Checks since the last change:')
  const after = record.steps.slice(last + 1).filter(step => isCheckKind(step.kind))
  for (const step of after.slice(-8)) lines.push(`  [${step.outcome}] ${stepText(step)}`)
  if (!after.length) lines.push('  (none yet)')
  if (after.length > 8) lines.push(`  … ${after.length - 8} earlier check(s) not shown`)
  const gaps = record.verdict === 'open' ? completionGapsFor(record) : []
  if (gaps.length) {
    const other = gaps.filter(gap => !outstanding.includes(gap))
    lines.push('"completed" cannot land yet:' + (other.length ? '' : ' clear the outstanding checks above.'), ...other.map(gap => `  - ${gap}`))
  } else if (record.verdict === 'open' || record.verdict === 'completed') {
    if (record.verdict === 'open') lines.push('"completed" can land now: { op: "finish", verdict: "completed" }.')
    if (newestCheckSinceLastChange(record)?.check?.tree === null) {
      lines.push('The working tree could not be measured when the newest check ran (no git repository here, or one too large or too slow to scan), so a file changed outside Mercury after that check would go unseen.')
    }
  }
  if (record.unresolved.length) lines.push('Unresolved:', ...record.unresolved.map(item => `  - ${item}`))
  lines.push(record.id ? refLine(record.id) : 'Saved as mercury://ide/transaction/<id> when you finish.')
  return lines.join('\n')
}

async function runStatus(from: string, owner: OwnerKey, context: ToolUseContext): Promise<Output> {
  const id = openTransactionIdFor(from)
  const record = id ? getTransaction(id, from) : txJournalFor(from)
  if (record) return { op: 'status', result: await describeRecord(record, owner, context), outcome: 'no-change' }
  const latest = latestTransaction(from)
  return {
    op: 'status', outcome: 'no-change',
    result: 'Nothing recorded at this root since the last finish. Changes (Edit, Write, ChangeSet, AstEdit, NotebookEdit, LSP writes, Structure) and checks (Bash or Test runs) are recorded here as they happen.' +
      (latest ? `\nLatest record: ${latest.id} [${latest.verdict}] ${latest.intent} — ${refLine(latest.id)}` : ''),
  }
}

async function runFinish(input: Input, from: string, owner: OwnerKey, context: ToolUseContext): Promise<Output> {
  const id = openTransactionIdFor(from) ?? (await saveTxJournal(from, owner))?.id
  if (!id) return { op: 'finish', result: 'Nothing to finish — no transaction is open at this root.', outcome: 'no-change' }
  const finished = await finishTransaction({ id, owner, verdict: input.verdict!, from, unresolved: input.unresolved })
  if (finished.state !== 'ok') {
    const result = finished.missing.length
      ? [`"completed" refused on ${id}: ${finished.missing.length} thing(s) missing.`,
        ...finished.missing.map(gap => `  - ${gap}`),
        'The record stays open and keeps recording. To close it now, finish with verdict "failed" or "abandoned" and name what is left in unresolved.',
        refLine(id)].join('\n')
      : finished.reason
    return { op: 'finish', result, outcome: 'failed' }
  }
  clearTxJournal(from)
  return {
    op: 'finish', outcome: finished.record.verdict === 'completed' ? 'succeeded' : 'no-change',
    result: `Finished ${id} as ${finished.record.verdict}.\n${await describeRecord(finished.record, owner, context)}`,
  }
}

export const transactionCall: ToolCall<Input, Output> = async (input, context) => {
  const startedAt = Date.now()
  const from = getCwd()
  const owner = ownerFromToolUseContext(context)
  let output: Output
  try {
    output = await inTxCaptureLane(from, () => input.op === 'status'
      ? runStatus(from, owner, context) : runFinish(input, from, owner, context))
  } catch (err) {
    output = { op: input.op, outcome: 'failed',
      result: `${input.op} failed: ${err instanceof Error ? err.message : String(err)} — run { op: "status" } to see what the record holds now` }
  }
  return {
    data: output,
    effect: { outcome: output.outcome, operation: `transaction.${input.op}`, changedPaths: [],
      evidence: output.result.split('\n')[0]?.slice(0, 200) ?? '', startedAt, completedAt: Date.now() },
  }
}

export const transactionChecks = {
  async validateInput(input: Input) {
    if (input.op === 'finish' && input.verdict == null) {
      return { result: false as const,
        message: 'finish requires verdict: "completed" | "failed" | "abandoned".', errorCode: 1 }
    }
    return { result: true as const }
  },
  async checkPermissions(input: Input, context: ToolUseContext): Promise<PermissionDecision> {
    const from = getCwd()
    const permissionContext = context.getAppState().toolPermissionContext
    const remote = checkUncPathPermission(from, permissionContext)
    if (remote && remote.behavior !== 'allow') return remote
    const id = openTransactionIdFor(from)
    const record = id ? getTransaction(id, from) : txJournalFor(from) ?? latestTransaction(from)
    if (record) {
      const remote = checkUncPathPermission(record.projectRoot, permissionContext)
      if (remote && remote.behavior !== 'allow') return remote
    }
    return { behavior: 'allow', updatedInput: input }
  },
} satisfies ToolChecks<Input>
