import type { UUID } from 'node:crypto'

import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import type { ToolCall, ToolEffectOutcome } from '../kit/tool.js'
import type { InlineChangeViewData } from '../kit/inlineChangeViewData.js'
import { runVerbatimTextCommit } from '../engines/change-transaction/changeSetCommit.js'
import { changeTransactionEnabled } from '../engines/change-transaction/contracts.js'
import { dropSeenLines } from '../engines/change-transaction/seenLines.js'
import { mintFileAnchor } from '../engines/change-transaction/snapshotAnchor.js'
import { rememberAnchoredSnapshot } from '../engines/change-transaction/snapshotRing.js'
import { getLspServerManager } from '../../integrations/lsp/serverManagerLifecycle.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import {
  activateConditionalSkillsForPaths,
  addSkillDirectories,
  discoverSkillDirsForPaths,
} from '../../integrations/skills/loadSkillsDir.js'
import {
  renderLeftOut,
  renderSearchTrailer,
  type AstRewritePlan,
  type AstScope,
} from '../engines/structure/astPatterns.js'
import { getCwd } from '../../platform/files/cwd.js'
import { isEnvTruthy } from '../../platform/environment/envUtils.js'
import { getFileModificationTime } from '../../platform/files/file.js'
import { fileHistoryEnabled, fileHistoryTrackEdit } from '../engines/change-transaction/fileHistory.js'
import { checkWritePermissionForTool, isLeaseDenial } from '../../permissions/rules/filesystem.js'
import { clipWithEllipsis, plural } from '../../platform/text/strings.js'
import { syncServersAfterWrite } from '../lsp/mercuryOps.js'
import { pathShim, planFor, type Input, type Output } from './AstEditTool.js'
import { passedOver } from '../../platform/errors/passedOver.js'

function changeViewOf(plan: AstRewritePlan, state: 'proposed' | 'applied'): InlineChangeViewData {
  return {
    state,
    action: 'rewrite',
    files: plan.files.map(f => ({
      file: f.rel,
      hunks: f.hunks,
      ...(f.omittedHunks > 0 ? { omittedHunks: f.omittedHunks } : {}),
      changedLines: f.changedLines,
    })),
    matchCount: plan.matchCount,
    hunkCount: plan.files.reduce((n, f) => n + f.hunks.length + f.omittedHunks, 0),
    refs: [],
  }
}

function renderBatchSummaryLines(plan: AstRewritePlan): string[] {
  const batch = plan.batch
  if (!batch) return []
  const lines: string[] = ['Rules:']
  for (const r of batch.rules) {
    const pat = JSON.stringify(clipWithEllipsis(r.pattern.replace(/\s+/g, ' '), 50))
    const rw = JSON.stringify(clipWithEllipsis(r.rewrite.replace(/\s+/g, ' '), 50))
    const unch = r.unchangedMatches > 0 ? ` (${r.unchangedMatches} already rewritten)` : ''
    lines.push(
      `  rule ${r.ruleIndex} (${pat} → ${rw}): ${r.changedMatches} ${plural(r.changedMatches, 'rewrite')} in ${r.filesChanged} ${plural(r.filesChanged, 'file')}${unch}`,
    )
  }
  lines.push(
    `Matched nothing: ${batch.unmatchedRules.length > 0 ? batch.unmatchedRules.map(i => `rule ${i}`).join(', ') : 'none'}.`,
  )
  if (batch.coalesced.length > 0) {
    const shown = batch.coalesced.slice(0, 20).map(c => `${c.rel}:${c.line}:${c.col} [rules ${c.ruleIndices.join(', ')}]`)
    const more = batch.coalesced.length > 20 ? `; +${batch.coalesced.length - 20} more` : ''
    lines.push(`Coalesced edits (${batch.coalesced.length}): ${shown.join('; ')}${more}.`)
  } else {
    lines.push('Coalesced edits: none.')
  }
  return lines
}

function dryRunText(scope: AstScope, plan: AstRewritePlan): string {
  const files = plan.files.length
  const batch = plan.batch
  const lines: string[] = [
    batch
      ? `Dry run — ${plan.matchCount} ${plural(plan.matchCount, 'match', 'matches')} in ${files} ${plural(files, 'file')} would change across ${batch.rules.length} ${plural(batch.rules.length, 'rule')}; nothing written.${
          plan.unchangedMatches > 0 ? ` ${plan.unchangedMatches} ${plural(plan.unchangedMatches, 'match', 'matches')} already in the rewritten form stay untouched.` : ''
        }`
      : `Dry run — ${plan.matchCount} ${plural(plan.matchCount, 'match', 'matches')} in ${files} ${plural(files, 'file')} would change; nothing written.${
          plan.unchangedMatches > 0 ? ` ${plan.unchangedMatches} ${plural(plan.unchangedMatches, 'match', 'matches')} already in the rewritten form stay untouched.` : ''
        }`,
  ]
  if (batch) lines.push(...renderBatchSummaryLines(plan))
  for (const f of plan.files) {
    if (batch) {
      const changes = batch.fileChanges.get(f.rel) ?? []
      const shown = changes.slice(0, 30).map(c => `${c.line}:${c.col} [rule${c.ruleIndices.length > 1 ? 's' : ''} ${c.ruleIndices.join('+')}]`).join(', ')
      const more = changes.length > 30 ? `, +${changes.length - 30} more` : ''
      lines.push('', `Rule attribution for ${f.rel}: ${shown}${more}`, f.diff)
    } else {
      lines.push('', f.diff)
    }
    if (f.diffOmittedLines > 0) lines.push(`(… ${f.diffOmittedLines} more diff ${plural(f.diffOmittedLines, 'line')} in ${f.rel})`)
  }
  lines.push('', `plan: ${plan.token} — write these changes with apply: true, plan: "${plan.token}" (refused if any of these files changes first).`)
  lines.push(...renderSearchTrailer(scope, plan.search), ...renderLeftOut(plan.leftOut))
  return lines.join('\n')
}

export const astEditCall: ToolCall<Input, Output> = async (input, context, _canUseTool, parentMessage) => {
  const startedAt = Date.now()
  const { scope, plan } = await planFor(input, context)
  const base = {
    pattern: input.rules ? input.rules.map(r => r.pattern).join(' ; ') : (input.pattern ?? ''),
    rewrite: input.rules ? input.rules.map(r => r.rewrite).join(' ; ') : (input.rewrite ?? ''),
    scope: scope.display,
    matchCount: plan.matchCount,
    fileCount: plan.files.length,
  }

  if (plan.files.length === 0) {
    const already = plan.unchangedMatches > 0
    const emptyScope = scope.files.length === 0
    const targetLabel = input.rules
      ? `${input.rules.length} ${plural(input.rules.length, 'rule')}`
      : JSON.stringify(input.pattern)
    const head = emptyScope
      ? `Nothing searched: no files with a supported language ${scope.singleFile ? scope.display : `under ${scope.display}`}${scope.glob ? ` matching ${scope.glob}` : ''}${scope.lang ? ` in ${scope.lang.name}` : ''} — nothing to rewrite.`
      : already
        ? `${plan.unchangedMatches} ${plural(plan.unchangedMatches, 'match', 'matches')} of ${targetLabel} already read exactly as the rewrite — nothing to write.`
        : `No matches for ${targetLabel} — nothing to rewrite.`
    const trailer = renderSearchTrailer(scope, plan.search)
    const text = [head, ...renderBatchSummaryLines(plan), ...(emptyScope ? trailer.slice(1) : trailer), ...renderLeftOut(plan.leftOut)].join('\n')
    return {
      data: { ...base, state: already ? ('no-change' as const) : ('no-matches' as const), text, changedPaths: [] } satisfies Output,
      effect: {
        outcome: 'no-change' as const,
        operation: 'ast.preview',
        changedPaths: [],
        evidence: already ? `${plan.unchangedMatches} match(es) already in the rewritten form` : `no structural matches in ${scope.files.length} file(s)`,
        startedAt,
        completedAt: Date.now(),
      },
    }
  }

  if (input.apply !== true) {
    return {
      data: {
        ...base,
        state: 'dry-run' as const,
        text: dryRunText(scope, plan),
        plan: plan.token,
        changedPaths: [],
        changeView: changeViewOf(plan, 'proposed'),
      } satisfies Output,
      effect: {
        outcome: 'succeeded' as const,
        operation: 'ast.preview',
        changedPaths: [],
        evidence: `dry run: ${plan.matchCount} match(es) in ${plan.files.length} file(s), plan ${plan.token}`,
        startedAt,
        completedAt: Date.now(),
        details: { plan: plan.token, matches: plan.matchCount, files: plan.files.length },
      },
    }
  }

  if (input.plan?.trim() !== plan.token) {
    const whatDiffered = input.rules
      ? 'a file, the rules or the scope differs from the dry run you read'
      : 'a file, the pattern, the rewrite or the scope differs from the dry run you read'
    throw new Error(
      `Plan ${input.plan} does not match the current dry run (${plan.token}): ${whatDiffered}. Nothing was written. The current dry run follows — apply it with plan: "${plan.token}" if it is what you want.\n\n${dryRunText(scope, plan)}`,
    )
  }

  const permCtx = context.getAppState().toolPermissionContext
  const denied: string[] = []
  let ruled = false
  for (const f of plan.files) {
    const decision = checkWritePermissionForTool(pathShim, { file_path: f.abs }, permCtx)
    if (decision.behavior === 'allow') continue
    if (decision.behavior === 'deny') {
      const leased = isLeaseDenial(decision)
      ruled ||= !leased
      denied.push(`${f.rel} — ${leased ? decision.message : 'denied by a rule'}`)
      continue
    }
  }
  if (denied.length > 0) {
    const rows = denied.map(row => `  ${row}`)
    throw new Error(
      `Apply refused — ${rows.length} ${plural(rows.length, 'file')} not writable:\n${rows.join('\n')}\nNothing was written (a denied path refuses the whole edit). ${ruled ? 'Adjust permission rules, then apply again.' : 'Apply again once the paths above are free.'}`,
    )
  }
  if (context.abortController.signal.aborted) {
    throw new Error('Cancelled before writing — nothing was written.')
  }

  const owner = ownerFromToolUseContext(context)
  for (const f of plan.files) {
    if (fileHistoryEnabled()) {
      await fileHistoryTrackEdit(context.updateFileHistoryState, f.abs, parentMessage.uuid as UUID)
    }
  }

  const outcome = await runVerbatimTextCommit({
    ownerKey: owner,
    source: 'ast-edit',
    files: plan.files.map(f => ({ canonicalPath: f.abs, originalText: f.before, plannedText: f.after })),
    signal: context.abortController.signal,
  })
  switch (outcome.kind) {
    case 'stale': {
      const rels = outcome.stalePaths.map(p => plan.files.find(f => f.abs === p)?.rel ?? p)
      throw new Error(`Stale — changed since the dry run: ${rels.join(', ')}. Nothing was written. Run the dry run again and apply the new plan.`)
    }
    case 'cancelled':
      throw new Error('Cancelled before writing — nothing was written.')
    case 'in-flight':
      throw new Error(`Another live Mercury process is committing this exact change (operation ${outcome.operationId}) — nothing was written here.`)
    case 'failed-restored':
      throw new Error(
        `Apply FAILED (${outcome.reason}) — partial application is failure; every touched file was restored to its original bytes and VERIFIED by reread.`,
      )
    case 'indeterminate': {
      const rels = outcome.divergedPaths.map(p => plan.files.find(f => f.abs === p)?.rel ?? p)
      throw new Error(
        `Apply INDETERMINATE (${outcome.reason}) — the final state differs from both the plan and the original at: ${rels.join(', ')}; re-read those files before relying on them.`,
      )
    }
    case 'replayed': {
      const text = `Plan ${plan.token} was already committed — replayed the prior result without writing twice (${outcome.changedPaths.length} ${plural(outcome.changedPaths.length, 'file')}).`
      return {
        data: { ...base, state: 'no-change' as const, text, plan: plan.token, changedPaths: [], changeView: changeViewOf(plan, 'applied') } satisfies Output,
        effect: {
          outcome: 'no-change' as const,
          operation: 'file.astEdit',
          changedPaths: [],
          evidence: `replayed committed plan ${plan.token}`,
          startedAt,
          completedAt: Date.now(),
          details: { plan: plan.token, replayedOperationId: outcome.operationId },
        },
      }
    }
    case 'committed':
      break
  }

  const lspManager = getLspServerManager()
  const syncFailures: string[] = []
  const anchors = new Map<string, string>()
  for (const f of plan.files) {
    context.nestedMemoryAttachmentTriggers?.add(f.abs)
    context.readFileState.set(f.abs, {
      content: f.after,
      timestamp: getFileModificationTime(f.abs),
      offset: undefined,
      limit: undefined,
    })
    if (lspManager) {
      const sync = await syncServersAfterWrite(lspManager, f.abs, f.after, f.before, owner)
      if (!sync.ok) syncFailures.push(`${f.rel}: ${sync.reason}`)
    }
    const anchor = mintFileAnchor(f.after)
    anchors.set(f.abs, anchor)
    rememberAnchoredSnapshot(owner, anchor, f.after, f.abs)
    dropSeenLines(owner, f.abs)
  }
  if (!isEnvTruthy(flagEnv('MERCURY_BARE'))) {
    const paths = plan.files.map(f => f.abs)
    discoverSkillDirsForPaths(paths, getCwd())
      .then(dirs => (dirs.length > 0 ? addSkillDirectories(dirs) : undefined))
      .catch(passedOver)
    activateConditionalSkillsForPaths(paths, getCwd())
  }

  const withAnchors = changeTransactionEnabled()
  const rows = plan.files.map(f => {
    if (plan.batch) {
      const changes = plan.batch.fileChanges.get(f.rel) ?? []
      const ruleSet = [...new Set(changes.flatMap(c => c.ruleIndices))].sort((a, b) => a - b)
      return `  ${f.rel} — ${f.matchCount} ${plural(f.matchCount, 'rewrite')} (rule${ruleSet.length === 1 ? '' : 's'} ${ruleSet.join(', ')})${withAnchors ? ` (anchor: ${anchors.get(f.abs)})` : ''}`
    }
    return `  ${f.rel} — ${f.matchCount} ${plural(f.matchCount, 'rewrite')}${withAnchors ? ` (anchor: ${anchors.get(f.abs)})` : ''}`
  })
  const text = [
    `Applied ${plan.matchCount} structural ${plural(plan.matchCount, 'rewrite')} in ${plan.files.length} ${plural(plan.files.length, 'file')} (re-read verified):`,
    ...rows,
    ...renderBatchSummaryLines(plan),
    ...renderLeftOut(plan.leftOut),
    ...(syncFailures.length > 0
      ? [`Written and verified, but the editor/language-server sync failed for: ${syncFailures.join('; ')} — re-open those files before relying on live diagnostics.`]
      : []),
  ].join('\n')
  const effectOutcome: ToolEffectOutcome = syncFailures.length > 0 ? 'indeterminate' : 'succeeded'
  return {
    data: {
      ...base,
      state: 'applied' as const,
      text,
      plan: plan.token,
      changedPaths: outcome.changedPaths,
      changeView: changeViewOf(plan, 'applied'),
    } satisfies Output,
    effect: {
      outcome: effectOutcome,
      operation: 'file.astEdit',
      changedPaths: outcome.changedPaths,
      evidence:
        syncFailures.length > 0
          ? `wrote ${outcome.changedPaths.length} file(s), re-read verified; editor sync failed for ${syncFailures.length}`
          : `applied ${plan.matchCount} structural rewrite(s) in ${plan.files.length} file(s), re-read verified`,
      startedAt,
      completedAt: Date.now(),
      details: { plan: plan.token, matches: plan.matchCount, files: plan.files.length, operationId: outcome.operationId },
    },
  }
}
