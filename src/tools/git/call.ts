import * as path from 'node:path'
import type { ToolCall, ToolEffectOutcome, ToolUseContext, ToolChecks } from '../kit/tool.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { type GitPlanGroup, gitGraphEnabled } from '../../platform/git-graph/contracts.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { repositoryDenied, repositoryReadDecision, withheldLine } from '../../integrations/resources/referencePaths.js'
import { resolveRepoFolder } from '../../platform/git-graph/repoFolder.js'
import { gitFilterSkipMessages } from '../../platform/git/spawnArgs.js'
import { applyResolution, prepareResolution, storedResolution } from '../../platform/git-graph/conflictRegions.js'
import {
  commitIdentityLine,
  gitCommitMeta,
  gitConflicts,
  gitDiff,
  gitMergeBase,
  gitStatus,
  gitWorktrees,
} from '../../platform/git-graph/observe.js'
import { fileHistoryEnabled, maybeExpandFilePath } from '../engines/change-transaction/fileHistory.js'
import {
  applyPlan,
  preparePlan,
  resolveConflict,
  restoreStaged,
  stageSelection,
  verifyPlan,
} from '../../platform/git-graph/plan.js'
import { type Input, type Output, folderOf, GitTool, showResolution, MUTATING_OPS, namedFolder } from './GitTool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { stat } from 'node:fs/promises'
import { checkReadPermissionForTool, checkWritePermissionForTool, isLeaseDenial } from '../../permissions/rules/filesystem.js'
import { plural } from '../../platform/text/strings.js'

function repoHostOffLine(): string {
  return `repository-host reads are disabled (MERCURY_REPO_HOST=${flagEnv('MERCURY_REPO_HOST')?.trim() || '0'})`
}

async function runOp(
  input: Input,
  context: ToolUseContext,
  root: string,
): Promise<{ result: string; outcome: ToolEffectOutcome; changedPaths?: string[] }> {
  const owner = ownerFromToolUseContext(context)
  const denied = await repositoryDenied(context?.getAppState?.()?.toolPermissionContext, root)

  switch (input.op) {
    case 'status': {
      return statusOp(root, denied)
    }
    case 'diff': {
      return diffOp(input, root, denied)
    }
    case 'show': {
      return showOp(input, root, denied)
    }
    case 'worktree': {
      return worktreeOp(root)
    }
    case 'conflicts': {
      return conflictsOp(root, owner, denied)
    }
    case 'mergebase': {
      return mergebaseOp(input, root)
    }
    case 'plan': {
      return planOp(input, context, root, owner)
    }
    case 'apply': {
      return applyOp(input, context, root, owner)
    }
    case 'stage': {
      return stageOp(input, root)
    }
    case 'restore': {
      return restoreOp(input, root)
    }
    case 'resolve': {
      if (input.resolutions) {
        const prepared = resolutionFor(input, root, owner)
        if ('reason' in prepared) return { result: `resolve refused: ${prepared.reason}`, outcome: 'failed' }
        for (const file of prepared.files) {
          const judged = await repositoryReadDecision(GitTool.name, file.path, input, context.getAppState().toolPermissionContext, root) ?? undefined
          const refused = judged?.behavior === 'deny' ? judged : editDenial(file.path, root, input, context)
          if (refused) return { result: refused.message ?? 'read denied', outcome: 'failed' }
        }
        const out = await applyResolution(prepared, context.abortController?.signal)
        return out.state === 'refused' ? { result: `resolve refused: ${out.reason}`, outcome: 'failed' } : { result: out.detail, outcome: 'succeeded', changedPaths: out.changedPaths }
      }
      if (!input.path || (!input.take && input.content === undefined)) {
        return { result: 'resolve needs resolutions, or path with take (ours|theirs|base|both) or content', outcome: 'failed' }
      }
      const out = resolveConflict(
        owner,
        root,
        input.path,
        input.take ? { take: input.take } : { content: input.content! },
      )
      if (out.state === 'refused') return { result: `resolve refused: ${out.reason}`, outcome: 'failed' }
      return {
        result: out.detail,
        outcome: 'succeeded',
        changedPaths: [path.resolve(root, input.path)],
      }
    }
    case 'verify': {
      if (!input.planId) return { result: 'verify needs planId', outcome: 'failed' }
      return { result: verifyPlan(owner, root, input.planId), outcome: 'no-change' }
    }
    case 'reviewContext': {
      const { composeReviewContext } = await import('../../platform/repo-host/repoHost.js')
      const out = await composeReviewContext(root, {
        ...(input.pr !== undefined ? { pr: input.pr } : {}),
      })
      if (out.state !== 'ok') {
        return { result: `review context unavailable: ${out.note}\nremedy: ${out.remedy}`, outcome: 'failed' }
      }
      const c = out.context
      return {
        result: [
          `review context (${c.scope})${c.prTitle ? ` — ${c.prTitle}` : ''}:`,
          ...c.files.slice(0, 40).map(f => `  ${f.path} +${f.additions} -${f.deletions}`),
          ...(c.files.length > 40 ? [`  … +${c.files.length - 40} more`] : []),
          `impact: ${c.impactRef} · diagnostics: ${c.diagnosticsNote}`,
          ...(c.unavailable.length ? [`unavailable: ${c.unavailable.join(' · ')}`] : []),
          'record findings with op:"reviewRecord" (paths must stay inside this set) — resource: mercury://repo/review/context',
        ].join('\n'),
        outcome: 'no-change',
      }
    }
    case 'fileAtRef': {
      if (!input.ref || !input.path) return { result: 'fileAtRef needs ref + path', outcome: 'failed' }
      const { gitFileAtRef } = await import('../../platform/git-graph/observe.js')
      const f = gitFileAtRef(root, input.ref, input.path)
      if ('state' in f) return { result: f.note, outcome: 'failed' }
      if (f.binary) {
        return {
          result: `${f.path} @ ${f.ref} — BINARY blob, ${f.bytes} byte(s); content not rendered (checkout locally to inspect)`,
          outcome: 'no-change',
        }
      }
      const lines = f.text === '' ? [] : f.text.replace(/\n$/, '').split('\n')
      const shown = lines.slice(0, 60)
      return {
        result: [
          `${f.path} @ ${f.ref} — ${f.bytes} byte(s), ${lines.length} line(s)${f.truncated ? ' · TRUNCATED at 400KB' : ''}`,
          ...shown,
          ...(lines.length > shown.length ? [`… +${lines.length - shown.length} more line(s) — full content: mercury://git/at/${f.ref}/${f.path}`] : [`full content: mercury://git/at/${f.ref}/${f.path}`]),
        ].join('\n'),
        outcome: 'no-change',
      }
    }
    case 'tree': {
      if (!input.ref) return { result: 'tree needs ref (and optionally path)', outcome: 'failed' }
      const { gitTreeAtRef } = await import('../../platform/git-graph/observe.js')
      const whole = gitTreeAtRef(root, input.ref, input.path)
      if ('state' in whole) return { result: whole.note, outcome: 'failed' }
      const t = { ...whole, entries: whole.entries.filter(e => !denied(whole.path ? `${whole.path}/${e.name}` : e.name)) }
      return {
        result: [
          `${input.ref}${t.path ? `:${t.path}` : ''} — ${t.entries.length} entr${t.entries.length === 1 ? 'y' : 'ies'}${t.truncated ? ' (TRUNCATED at 500)' : ''}`,
          ...t.entries.map(e => `  ${e.type === 'tree' ? 'd' : e.type === 'blob' ? '-' : e.type[0]} ${e.name}${e.size !== null ? ` (${e.size}B)` : ''}`),
          ...withheldLine(whole.entries.length - t.entries.length, 'entry', 'entries'),
        ].join('\n'),
        outcome: 'no-change',
      }
    }
    case 'compare': {
      if (!input.refA || !input.refB) return { result: 'compare needs refA (base) + refB (head)', outcome: 'failed' }
      const { gitCompare } = await import('../../platform/git-graph/observe.js')
      const c = gitCompare(root, input.refA, input.refB)
      if ('state' in c) return { result: c.note, outcome: 'failed' }
      return {
        result: [
          `${c.base}...${c.head}: head is ${c.ahead} ahead, ${c.behind} behind · merge-base ${c.mergeBase.slice(0, 12)}`,
          ...(c.commitsAhead.length ? ['ahead:', ...c.commitsAhead.map(x => `  ${x.sha.slice(0, 8)} ${x.subject}`)] : []),
          ...(c.commitsBehind.length ? ['behind:', ...c.commitsBehind.map(x => `  ${x.sha.slice(0, 8)} ${x.subject}`)] : []),
          `files (three-dot): ${c.files.filter(f => !denied(f.path)).length}${c.filesTruncated ? '+ (truncated)' : ''}`,
          ...c.files.filter(f => !denied(f.path)).slice(0, 30).map(f => `  ${f.path} +${f.additions} -${f.deletions}`),
          ...withheldLine(c.files.filter(f => denied(f.path)).length),
        ].join('\n'),
        outcome: 'no-change',
      }
    }
    case 'hostSearch': {
      const { repoHostEnabled, searchHost } = await import('../../platform/repo-host/repoHost.js')
      if (!repoHostEnabled()) return { result: repoHostOffLine(), outcome: 'failed' }
      if (!input.searchKind || !input.query) return { result: 'hostSearch needs searchKind (code·commits·prs·issues) + query', outcome: 'failed' }
      const out = await searchHost(root, input.searchKind, input.query, input.limit)
      if (out.state !== 'ok') return { result: `${out.note}\nremedy: ${out.remedy}`, outcome: 'failed' }
      return {
        result: out.rows.length
          ? [
              `${out.kind} search: ${out.rows.length} row(s) for ${JSON.stringify(input.query)}`,
              ...out.rows.map(r => `  ${r.title}${r.detail ? ` [${r.detail}]` : ''} — ${r.repo}${r.url ? ` · ${r.url}` : ''}`),
            ].join('\n')
          : `no ${input.searchKind} results for ${JSON.stringify(input.query)}`,
        outcome: 'no-change',
      }
    }
    case 'prDiff': {
      const { repoHostEnabled, fetchPrDiffFiles, fetchPrDiffPage } = await import('../../platform/repo-host/repoHost.js')
      if (!repoHostEnabled()) return { result: repoHostOffLine(), outcome: 'failed' }
      if (input.file) {
        const out = await fetchPrDiffPage(root, input.file, input.page ?? 0, input.pr)
        if (out.state !== 'ok') return { result: `${out.note}\nremedy: ${out.remedy}`, outcome: 'failed' }
        return {
          result: [
            `${out.file} (+${out.additions} -${out.deletions}) — page ${out.page + 1}/${out.pages}`,
            ...(out.incompleteNote ? [`INCOMPLETE: ${out.incompleteNote}`] : []),
            ...out.lines,
            ...(out.page + 1 < out.pages ? [`… next: page:${out.page + 1}`] : []),
          ].join('\n'),
          outcome: 'no-change',
        }
      }
      const out = await fetchPrDiffFiles(root, input.pr)
      if (out.state !== 'ok') return { result: `${out.note}\nremedy: ${out.remedy}`, outcome: 'failed' }
      return {
        result: [
          `PR diff: ${out.totalFiles} changed file(s)${out.totalFiles > out.files.length ? ` (showing ${out.files.length})` : ''} — page one with file:"<path>"${out.bounded ? ' · BOUNDED parse (200 hunks / 120 lines-per-hunk) — per-file pages may be incomplete and say so' : ''}`,
          ...out.files.map(f => `  ${f.path} +${f.additions} -${f.deletions} (${f.hunks} hunk(s))`),
        ].join('\n'),
        outcome: 'no-change',
      }
    }
    case 'runs': {
      const { repoHostEnabled, fetchRun, fetchRuns } = await import('../../platform/repo-host/repoHost.js')
      if (!repoHostEnabled()) return { result: repoHostOffLine(), outcome: 'failed' }
      if (input.run) {
        const out = await fetchRun(root, input.run)
        if (out.state !== 'ok') return { result: `${out.note}\nremedy: ${out.remedy}`, outcome: 'failed' }
        const r = out.run
        return {
          result: [
            `run ${r.id} (${r.workflow}) — ${r.status}${r.conclusion ? ` / ${r.conclusion}` : ''} · ${r.title}`,
            ...r.jobs.map(j => `  ${j.name}: ${j.status}${j.conclusion ? ` / ${j.conclusion}` : ''}`),
            ...(r.url ? [r.url] : []),
          ].join('\n'),
          outcome: 'no-change',
        }
      }
      const out = await fetchRuns(root, input.limit)
      if (out.state !== 'ok') return { result: `${out.note}\nremedy: ${out.remedy}`, outcome: 'failed' }
      return {
        result: out.runs.length
          ? out.runs.map(r => `  ${r.id} [${r.status}${r.conclusion ? `/${r.conclusion}` : ''}] ${r.workflow} · ${r.branch} · ${r.title}`).join('\n')
          : 'no workflow runs on the host for this repository',
        outcome: 'no-change',
      }
    }
    case 'runWatch': {
      const { repoHostEnabled } = await import('../../platform/repo-host/repoHost.js')
      if (!repoHostEnabled()) return { result: repoHostOffLine(), outcome: 'failed' }
      if (!input.run) return { result: 'runWatch needs run (the workflow-run id)', outcome: 'failed' }
      const { cancelRunWatch, watchRun } = await import('../../platform/repo-host/runWatch.js')
      if (input.cancel) {
        const record = cancelRunWatch(owner, input.run)
        return record
          ? {
              result: record.stopHookError
                ? `watch on run ${input.run} — ${record.stopHookError}`
                : `watch on run ${input.run} — stop requested (state: ${record.state})`,
              outcome: record.stopHookError ? 'failed' : 'succeeded',
            }
          : { result: `no live watch on run ${input.run} in this conversation`, outcome: 'no-change' }
      }
      const out = await watchRun(owner, root, input.run)
      if (out.state !== 'watching') return { result: `${out.note}\nremedy: ${out.remedy}`, outcome: 'failed' }
      const v = out.view
      return {
        result: [
          `watching run ${input.run}${v ? ` (${v.workflow}) — ${v.status}${v.conclusion ? ` / ${v.conclusion}` : ''}` : ''} [execution ${out.record.state}, gen ${out.record.generation}]`,
          'the watch lives on the execution plane (RUNS lane · /tasks) and settles from the observed conclusion;',
          `check: Git op:"runs" run:"${input.run}" · cancel: op:"runWatch" run:"${input.run}" cancel:true`,
        ].join('\n'),
        outcome: 'succeeded',
      }
    }
    case 'reviewRecord': {
      const { composeReviewContext, recordReview } = await import('../../platform/repo-host/repoHost.js')
      const ctx = await composeReviewContext(root, {
        ...(input.pr !== undefined ? { pr: input.pr } : {}),
      })
      if (ctx.state !== 'ok') {
        return { result: `review record unavailable: ${ctx.note}\nremedy: ${ctx.remedy}`, outcome: 'failed' }
      }
      const out = await recordReview({
        root,
        scope: ctx.context.scope,
        inspected: input.inspected ?? [],
        findings: input.findings ?? [],
        allowedPaths: ctx.context.files.map(f => f.path),
        ...(input.reviewNote ? { note: input.reviewNote } : {}),
      })
      if (out.state === 'refused') {
        return { result: `review record refused: ${out.reason}`, outcome: 'failed' }
      }
      return {
        result: `recorded review ${out.record.id} (${out.record.scope}) — ${out.record.findings.length} finding(s) · resource: mercury://repo/review/latest`,
        outcome: 'succeeded',
        changedPaths: [],
      }
    }
  }
}

type OpAnswer = { result: string; outcome: ToolEffectOutcome; changedPaths?: string[] }

function statusOp(root: string, denied: Awaited<ReturnType<typeof repositoryDenied>>): OpAnswer {
  const all = gitStatus(root)
  if ('state' in all) return { result: all.note, outcome: 'failed' }
  const s = { ...all, files: all.files.filter(f => !denied(f.path)) }
  const rows = s.files
    .slice(0, 40)
    .map(f => `  ${(f.staged || '.') + (f.unstaged || '.')} ${f.kind === 'untracked' ? '?' : f.kind === 'unmerged' ? 'U' : ' '} ${f.path}${f.origPath ? ` (from ${f.origPath})` : ''}`)
  return {
    result: [
      `${s.branch} @ ${s.head.slice(0, 8)}${s.upstream ? ` (${s.upstream} +${s.ahead} -${s.behind})` : ''} · digest ${s.digest}`,
      s.clean ? 'clean' : `${s.files.length} changed file(s):`,
      ...rows,
      ...(s.files.length > 40 ? [`  … +${s.files.length - 40} more (mercury://git/status)`] : []),
      ...withheldLine(all.files.length - s.files.length),
      'record: mercury://git/status',
    ].join('\n'),
    outcome: 'no-change',
  }
}

function diffOp(input: Input, root: string, denied: Awaited<ReturnType<typeof repositoryDenied>>): OpAnswer {
  const d = gitDiff(root, {
    scope: input.scope ?? 'worktree',
    ...(input.ref !== undefined && { ref: input.ref }),
    ...(input.paths !== undefined && { paths: input.paths }),
  })
  if ('state' in d) return { result: d.note, outcome: 'failed' }
  const files = d.files.filter(f => !denied(f.path))
  const hunks = d.hunks.filter(h => !denied(h.file))
  const fileRows = files.slice(0, 30).map(f => `  ${f.path} +${f.additions} -${f.deletions}${f.binary ? ' (binary)' : ''}`)
  const hunkRows = hunks.slice(0, 20).map(h => `  ${h.id} ${h.file} ${h.header} (+${h.additions} -${h.deletions})`)
  return {
    result: [
      `${d.scope}${d.ref ? ` ${d.ref}` : ''}: ${files.length} file(s), ${hunks.length} hunk(s)${d.truncated ? ' · TRUNCATED' : ''}`,
      ...fileRows,
      ...withheldLine(d.files.length - files.length),
      'hunks (stable ids for plan/stage):',
      ...hunkRows,
      ...(hunks.length > 20 ? [`  … +${hunks.length - 20} more (mercury://git/diff)`] : []),
    ].join('\n'),
    outcome: 'no-change',
  }
}

function showOp(input: Input, root: string, denied: Awaited<ReturnType<typeof repositoryDenied>>): OpAnswer {
  if (!input.sha) return { result: 'show needs sha', outcome: 'failed' }
  const c = gitCommitMeta(root, input.sha)
  if ('state' in c) return { result: c.note, outcome: 'failed' }
  return {
    result: [
      `${c.sha.slice(0, 12)} ${c.subject}`,
      `${c.author} <${c.authorEmail}> · ${c.date} · parents: ${c.parents.map(p => p.slice(0, 8)).join(', ') || '(root)'}`,
      ...c.files.filter(f => !denied(f.path)).slice(0, 30).map(f => `  ${f.status} ${f.path}`),
      ...withheldLine(c.files.filter(f => denied(f.path)).length),
      `record: mercury://git/commit/${c.sha}`,
    ].join('\n'),
    outcome: 'no-change',
  }
}

function worktreeOp(root: string): OpAnswer {
  const w = gitWorktrees(root)
  if ('state' in w) return { result: w.note, outcome: 'failed' }
  return {
    result: w.map(t => `  ${t.isMain ? 'main' : '    '} ${t.path} @ ${t.head.slice(0, 8)}${t.branch ? ` (${t.branch})` : ''}`).join('\n'),
    outcome: 'no-change',
  }
}

async function conflictsOp(root: string, owner: ReturnType<typeof ownerFromToolUseContext>, denied: Awaited<ReturnType<typeof repositoryDenied>>): Promise<OpAnswer> {
  const all = await gitConflicts(root, owner)
  if ('state' in all) return { result: all.note, outcome: 'failed' }
  if (all.length === 0) return { result: 'no unmerged conflicts', outcome: 'no-change' }
  const readable = all.filter(c => !denied(c.path))
  return {
    result: [...readable
      .flatMap(c => [`  ${c.id} ${c.path} (base ${c.base.length}L · ours ${c.ours.length}L · theirs ${c.theirs.length}L) — mercury://git/conflict/${c.id}`, ...(c.regions ?? []).slice(0, 50).map(r => `    ${r.id} lines ${r.startLine}-${r.endLine} — mercury://git/conflict/${c.id}/${r.id}`), ...((c.regions?.length ?? 0) > 50 ? [`    … ${c.regions!.length - 50} more regions — mercury://git/conflict/${c.id}`] : [])]), ...withheldLine(all.length - readable.length)]
      .join('\n'),
    outcome: 'no-change',
  }
}

function mergebaseOp(input: Input, root: string): OpAnswer {
  if (!input.refA || !input.refB) return { result: 'mergebase needs refA + refB', outcome: 'failed' }
  const base = gitMergeBase(root, input.refA, input.refB)
  if (typeof base !== 'string') return { result: base.note, outcome: 'failed' }
  return { result: `merge-base(${input.refA}, ${input.refB}) = ${base}`, outcome: 'no-change' }
}

function planOp(input: Input, context: ToolUseContext, root: string, owner: ReturnType<typeof ownerFromToolUseContext>): OpAnswer {
  if (!input.groups?.length) return { result: 'plan needs groups', outcome: 'failed' }
  const fileHistory = context.getAppState().fileHistory
  const mercuryTouched = fileHistory && fileHistoryEnabled()
    ? new Set([...fileHistory.trackedFiles].map(maybeExpandFilePath))
    : undefined
  const plan = preparePlan(owner, root, input.groups as GitPlanGroup[], mercuryTouched)
  if ('reason' in plan) return { result: `plan refused: ${plan.reason}`, outcome: 'failed' }
  const prov = plan.provenance ?? {}
  const mark = (f: string): string => (prov[f] === 'external' ? `${f} [EXTERNAL]` : f)
  const externalInGroups = plan.groups.flatMap(g => g.files).filter(f => prov[f] === 'external')
  return {
    result: [
      `${plan.id} [proposed] — ${plan.groups.length} group(s) on digest ${plan.digest}`,
      ...plan.groups.map((g, i) => `  ${i + 1}. ${plan.originalGroups ? `[group ${plan.originalGroups[i]}] ` : ''}${g.message.split('\n')[0]} — ${g.files.map(mark).join(', ')}${g.hunks ? ` (hunk subsets: ${Object.keys(g.hunks).join(', ')})` : ''}${plan.originalGroups ? `; depends on: ${g.dependsOn?.join(', ') || '(none)'}` : ''}`),
      plan.exclusions.length ? `exclusions (stay uncommitted): ${plan.exclusions.map(mark).join(', ')}` : 'no exclusions',
      externalInGroups.length ? `CAUTION: group(s) include work Mercury did not write this session — ${externalInGroups.join(', ')}; confirm these external edits belong in the commit` : '',
      plan.ambiguous.length ? `ambiguous (staged+unstaged; staging state re-derived, content never lost): ${plan.ambiguous.join(', ')}` : '',
      commitIdentityLine(root) ?? '',
      `NOTHING committed — apply with op:"apply" planId:"${plan.id}" (stale-safe)`,
      `record: mercury://git/plan/${plan.id}`,
    ].filter(Boolean).join('\n'),
    outcome: 'succeeded',
  }
}

function applyOp(input: Input, context: ToolUseContext, root: string, owner: ReturnType<typeof ownerFromToolUseContext>): OpAnswer {
  if (!input.planId) return { result: 'apply needs planId (gp-…)', outcome: 'failed' }
  const out = applyPlan(owner, input.planId, { signal: context.abortController?.signal })
  if (out.state === 'refused') {
    const created = out.commitsCreated?.length
      ? `\ncommits already created (they stand): ${out.commitsCreated.map(c => `${c.sha.slice(0, 8)} ${c.message.split('\n')[0]}`).join(' · ')}`
      : ''
    return { result: `apply refused [${out.code}]: ${out.reason}${created}`, outcome: 'failed' }
  }
  return {
    result: [
      `${input.planId} APPLIED — ${out.commits.length} commit(s):`,
      'Repository pre-commit and commit-msg hooks are not run for these commits.',
      ...out.commits.map(c => `  ${c.sha.slice(0, 8)} ${c.message.split('\n')[0]} (${c.files.length} file(s)) — mercury://git/commit/${c.sha} · mercury://transaction/${c.transactionId}`),
      ...gitFilterSkipMessages(root),
      `record: mercury://git/plan/${input.planId}`,
    ].join('\n'),
    outcome: 'succeeded',
  }
}

function stageOp(input: Input, root: string): OpAnswer {
  if (!input.files?.length) return { result: 'stage needs files', outcome: 'failed' }
  const out = stageSelection(root, input.files, input.hunks)
  if (out.state === 'refused') return { result: `stage refused: ${out.reason}`, outcome: 'failed' }
  return { result: out.detail, outcome: 'succeeded' }
}

function restoreOp(input: Input, root: string): OpAnswer {
  if (!input.files?.length) return { result: 'restore needs files', outcome: 'failed' }
  const out = restoreStaged(root, input.files)
  if (out.state === 'refused') return { result: `restore refused: ${out.reason}`, outcome: 'failed' }
  return { result: out.detail, outcome: 'succeeded' }
}

export const gitCall: ToolCall<Input, Output> = async (input, context) => {
  const startedAt = Date.now()
  const folder = folderOf(input)
  const placed = needsRepository(input) ? resolveRepoFolder(folder) : null
  let op: { result: string; outcome: ToolEffectOutcome; changedPaths?: string[] }
  if (placed !== null && placed.state === 'refused') {
    op = { result: placed.note, outcome: 'failed' }
  } else {
    const root = placed !== null ? placed.root : folder
    try {
      op = await runOp(input, context, root)
    } catch (err) {
      op = { result: `${input.op} failed: ${(err as Error).message}`, outcome: 'failed' }
    }
    if (placed !== null && placed.via === 'below') {
      op = { ...op, result: `${op.result}\nrepository: ${root} — the one git repository directly below ${folder}` }
    }
  }
  const output: Output = { op: input.op, result: op.result, outcome: op.outcome }
  const operation =
    input.op === 'apply'
      ? 'git.commit'
      : input.op === 'stage'
        ? 'git.stage'
        : input.op === 'restore'
          ? 'git.restore'
          : input.op === 'resolve'
            ? 'git.resolve'
            : `git.${input.op}`
  return {
    data: output,
    effect: {
      outcome: op.outcome,
      operation,
      changedPaths: op.changedPaths ?? [],
      evidence: op.result.split('\n')[0]?.slice(0, 160) ?? '',
      startedAt,
      completedAt: Date.now(),
    },
  }
}

function resolutionFor(input: Input, root: string, owner: ReturnType<typeof ownerFromToolUseContext>) {
  if (input.resolutionPlanId) {
    const plan = storedResolution(owner, input.resolutionPlanId)
    return plan && plan.root === root && plan.choices === JSON.stringify(input.resolutions)
      ? plan : { state: 'refused' as const, reason: `${input.resolutionPlanId} is stale — nothing written` }
  }
  return prepareResolution(owner, root, input.resolutions ?? [])
}

function editDenial(file: string, root: string, input: Input, context: ToolUseContext) {
  const judged = checkWritePermissionForTool({ name: 'Git', getPath: () => path.resolve(root, file) }, input, context.getAppState().toolPermissionContext)
  return judged.behavior === 'deny' && (judged.decisionReason?.type === 'rule' || isLeaseDenial(judged)) ? judged : null
}

function needsRepository(input: Input): boolean {
  if (input.op === 'apply') return false
  if (input.op === 'runWatch' && input.cancel === true) return false
  return true
}

export const gitChecks = {
  async checkPermissions(input: Input, context: ToolUseContext): Promise<ReturnType<typeof checkReadPermissionForTool>> {
    let resolutionFiles: string[] | undefined
    if (input.op === 'resolve' && input.resolutions) {
      const placed = resolveRepoFolder(folderOf(input))
      if (placed.state !== 'refused') {
        const plan = resolutionFor(input, placed.root, ownerFromToolUseContext(context))
        if (!('reason' in plan)) {
          for (const file of plan.files) {
            const judged = await repositoryReadDecision(GitTool.name, file.path, input, context.getAppState().toolPermissionContext, placed.root)
            if (judged?.behavior === 'deny') return judged
            const refused = editDenial(file.path, placed.root, input, context)
            if (refused) return refused
          }
          showResolution(input, plan)
          resolutionFiles = plan.files.map(file => file.path)
        }
      }
    }
    if (typeof input.path === 'string' && input.path !== '' && (input.op === 'fileAtRef' || input.op === 'tree' || input.op === 'resolve')) {
      const placed = needsRepository(input) ? resolveRepoFolder(folderOf(input)) : null
      const root = placed !== null && placed.state !== 'refused' ? placed.root : folderOf(input)
      const judged = await repositoryReadDecision(GitTool.name, input.path, input, context.getAppState().toolPermissionContext, root)
      if (judged !== null && (judged.behavior === 'deny' || (judged.behavior === 'ask' && input.op !== 'resolve'))) return judged
      const refused = input.op === 'resolve' ? editDenial(input.path, root, input, context) : null
      if (refused) return refused
    }
    if (!MUTATING_OPS.has(input.op)) {
      if (namedFolder(input) !== undefined) {
        return checkReadPermissionForTool(GitTool, input, context.getAppState().toolPermissionContext)
      }
      return { behavior: 'allow' as const, updatedInput: input }
    }
    const what =
      input.op === 'apply'
        ? `apply commit plan ${input.planId ?? ''} (creates local commits; never pushes; pre-commit and commit-msg hooks are not run)`
        : input.op === 'stage'
          ? `stage ${input.files?.join(', ') ?? ''}`
          : input.op === 'restore'
            ? `unstage ${input.files?.join(', ') ?? ''} (index only, working copy untouched)`
            : input.resolutions
              ? `resolve ${input.resolutions.length} conflict ${plural(input.resolutions.length, 'region')}${resolutionFiles?.length ? ` in ${resolutionFiles.join(', ')}` : ''}`
              : `resolve conflict ${input.path ?? ''}`
    const where = namedFolder(input) !== undefined ? ` in ${input.cwd}` : ''
    return { behavior: 'ask' as const, message: `Git ${what}${where}` }
  },
  async validateInput(input: Input) {
    if (!gitGraphEnabled()) {
      return { result: false as const, message: 'the git work graph is disabled (MERCURY_GIT_GRAPH=0)', errorCode: 1 }
    }
    const folder = namedFolder(input)
    if (folder !== undefined) {
      let entry
      try {
        entry = await stat(folder)
      } catch (err) {
        if (!isENOENT(err)) {
          return {
            result: false as const,
            message: err instanceof Error ? err.message : String(err),
            errorCode: 2,
          }
        }
        return {
          result: false as const,
          message: `cwd does not exist: ${input.cwd} (looked at ${folder}; the session folder is ${getCwd()})`,
          errorCode: 2,
        }
      }
      if (!entry.isDirectory()) {
        return { result: false as const, message: `cwd is not a folder: ${input.cwd} (${folder})`, errorCode: 2 }
      }
    }
    const named: Array<[string, string | undefined]> = [
      ['ref', input.ref],
      ['sha', input.sha],
      ['refA', input.refA],
      ['refB', input.refB],
      ['path', input.path],
      ...(input.paths ?? []).map(value => ['paths', value] as [string, string]),
      ...(input.files ?? []).map(value => ['files', value] as [string, string]),
      ...Object.keys(input.hunks ?? {}).map(value => ['hunks', value] as [string, string]),
      ...(input.groups ?? []).flatMap(group => group.files.map(value => ['groups.files', value] as [string, string])),
    ]
    const dashed = named.find(([, value]) => typeof value === 'string' && value.trimStart().startsWith('-'))
    if (dashed) return { result: false as const, message: `${dashed[0]} may not begin with a dash`, errorCode: 1 }
    if (input.op === 'resolve' && input.resolutions && (input.path !== undefined || input.take !== undefined || input.content !== undefined)) {
      return { result: false as const, message: 'resolve takes region choices or a whole-file path, not both', errorCode: 1 }
    }
    if (input.op === 'plan' && !input.groups?.length) {
      return { result: false as const, message: 'plan requires groups', errorCode: 1 }
    }
    if ((input.op === 'apply' || input.op === 'verify') && !input.planId) {
      return { result: false as const, message: `${input.op} requires planId`, errorCode: 1 }
    }
    return { result: true as const }
  },
} satisfies ToolChecks<Input>
