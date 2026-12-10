import { z } from 'zod/v4'
import * as path from 'node:path'
import type { ToolEffectOutcome, ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { getCwd } from '../../platform/files/cwd.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { gitGraphEnabled } from '../../platform/git-graph/contracts.js'
import { isEnvDefinedFalsy } from '../../platform/environment/envUtils.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { stat } from 'node:fs/promises'
import { expandPath } from '../../platform/files/path.js'
import { checkReadPermissionForTool, checkWritePermissionForTool, isLeaseDenial } from '../../permissions/rules/filesystem.js'
import { repositoryReadDecision } from '../../integrations/resources/referencePaths.js'
import { resolveRepoFolder } from '../../platform/git-graph/repoFolder.js'
import { plural } from '../../platform/text/strings.js'
import { observableResolution, prepareResolution, resolutionPreview, storedResolution, type ResolutionPlan } from '../../platform/git-graph/conflictRegions.js'

function repoHostDiscoveryEnabled(): boolean {
  return !isEnvDefinedFalsy(flagEnv('MERCURY_REPO_HOST'))
}
import { findPlan } from '../../platform/git-graph/plan.js'
import { GIT_TOOL_META } from '../kit/meta/git.js'
import { GIT_TOOL_NAME } from '../kit/names/git.js'

const OPS = [
  'status',
  'diff',
  'show',
  'worktree',
  'conflicts',
  'mergebase',
  'plan',
  'apply',
  'stage',
  'restore',
  'resolve',
  'verify',
  'reviewContext',
  'reviewRecord',
  'fileAtRef',
  'tree',
  'compare',
  'hostSearch',
  'prDiff',
  'runs',
  'runWatch',
] as const

const findingSchema = () =>
  z.strictObject({
    class: z.enum(['defect', 'question', 'polish']),
    severity: z.enum(['blocker', 'major', 'minor']),
    path: z.string().describe('Reviewed repo-relative path'),
    range: z.string().describe('L1 or L1-L5 (1-based)'),
    claim: z.string().describe('One-sentence claim'),
    evidence: z.string(),
    nextAction: z.string(),
  })

const groupSchema = () =>
  z.strictObject({
    files: z.array(z.string()).describe('Repo-relative files'),
    hunks: z
      .record(z.string(), z.array(z.string()))
      .optional()
      .describe('Per-file gh-… subsets from diff'),
    message: z.string().describe('Commit message'),
    checks: z.array(z.string()).optional().describe('Recorded, not run'),
    dependsOn: z.array(z.number().int().nonnegative()).optional().describe('Prerequisites (0-based)'),
  })

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.enum(OPS),
    cwd: z
      .string()
      .optional()
      .describe('Folder (default session); containing or sole child repo'),
    scope: z.enum(['worktree', 'staged', 'commit', 'range']).optional().describe('diff: default worktree'),
    ref: z.string().optional().describe('diff: SHA or A..B; fileAtRef/tree: ref'),
    paths: z.array(z.string()).optional().describe('diff: paths'),
    sha: z.string().optional().describe('show: SHA'),
    refA: z.string().optional().describe('mergebase: first; compare: base'),
    refB: z.string().optional().describe('mergebase: second; compare: head'),
    groups: z.array(groupSchema()).optional().describe('plan: dependsOn orders groups without committing'),
    planId: z.string().optional().describe('apply/verify: gp-…; tree digest checked; earlier groups stay committed if a later group fails'),
    files: z.array(z.string()).optional().describe('stage/restore: repo-relative files; restore only unstages'),
    hunks: z.record(z.string(), z.array(z.string())).optional().describe('stage: per-file gh-… ids'),
    path: z.string().optional().describe('resolve: conflict; fileAtRef: file; tree: optional directory'),
    take: z.enum(['ours', 'theirs', 'base', 'both']).optional().describe('resolve: side'),
    resolutions: z.array(z.strictObject({ region: z.string(), take: z.enum(['ours', 'theirs', 'base', 'both']).optional(), content: z.string().optional() })).optional().describe('resolve: region take/content'),
    content: z.string().optional().describe('resolve: text, not take'),
    pr: semanticNumber(z.number().int().positive().optional()).describe('reviewContext/prDiff: PR; default current branch (gh)'),
    findings: z.array(findingSchema()).optional().describe('reviewRecord: [] clean; needs inspected'),
    inspected: z.array(z.string()).optional().describe('reviewRecord: required with findings:[]'),
    reviewNote: z.string().optional().describe('reviewRecord: note'),
    searchKind: z.enum(['code', 'commits', 'prs', 'issues']).optional().describe('hostSearch: kind'),
    query: z.string().optional().describe('hostSearch: GitHub query'),
    limit: semanticNumber(z.number().int().positive().optional()).describe('hostSearch ≤50; runs ≤20; default 10'),
    file: z.string().optional().describe('prDiff: file (omit for list)'),
    page: semanticNumber(z.number().int().nonnegative().optional()).describe('prDiff: 0-based, 80 lines/page'),
    run: z.string().optional().describe('runs/runWatch: workflow run id; watch returns now, settles on conclusion'),
    cancel: z.boolean().optional().describe('runWatch: cancel watch for run'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType> & { resolutionPlanId?: string; resolutionPreview?: string }
export type Output = {
  op: Input['op']
  result: string
  outcome: ToolEffectOutcome
}

export function resolutionFor(input: Input, root: string, owner: ReturnType<typeof ownerFromToolUseContext>) {
  if (input.resolutionPlanId) {
    const plan = storedResolution(owner, input.resolutionPlanId)
    return plan && plan.root === root && plan.choices === JSON.stringify(input.resolutions)
      ? plan : { state: 'refused' as const, reason: `${input.resolutionPlanId} is stale — nothing written` }
  }
  return prepareResolution(owner, root, input.resolutions ?? [])
}

export function editDenial(file: string, root: string, input: Input, context: ToolUseContext) {
  const judged = checkWritePermissionForTool({ name: 'Git', getPath: () => path.resolve(root, file) }, input, context.getAppState().toolPermissionContext)
  return judged.behavior === 'deny' && (judged.decisionReason?.type === 'rule' || isLeaseDenial(judged)) ? judged : null
}

function showResolution(input: Input, plan: ResolutionPlan): void {
  input.resolutionPlanId = plan.id
  input.resolutionPreview = resolutionPreview(plan)
}

const MUTATING_OPS = new Set<Input['op']>(['apply', 'stage', 'restore', 'resolve'])

function namedFolder(input: Pick<Input, 'cwd'>): string | undefined {
  return input.cwd !== undefined && input.cwd.trim() !== '' ? expandPath(input.cwd) : undefined
}

export function folderOf(input: Pick<Input, 'cwd'>): string {
  return namedFolder(input) ?? getCwd()
}

export function needsRepository(input: Input): boolean {
  if (input.op === 'apply') return false
  if (input.op === 'runWatch' && input.cancel === true) return false
  return true
}

export type GitApplyPreview = {
  groups: Array<{ files: string[]; message: string; hunks?: Record<string, string[]> }>
  exclusions: string[]
}

export const GitTool = listedTool({
  name: GIT_TOOL_NAME,
  searchHint: repoHostDiscoveryEnabled()
    ? 'inspect repositories and hosted reviews; stage changes and preview commit groups'
    : 'inspect repositories; stage changes and preview commit groups',
  searchKeywords: [
    'status', 'diff', 'hunks', 'conflicts', 'commit', 'plans', 'atomic', 'stale-safe', 'multi-commit',
    'application', 'repository', 'read', 'file', 'tree', 'exact', 'ref', 'branch', 'compare', 'review', 'record',
    ...(repoHostDiscoveryEnabled() ? ['pull request', 'PR', 'checks', 'issue', 'context', 'host', 'hosted', 'search', 'paginated', 'workflow run', 'watch'] : []),
  ],
  capability: {
    intents: [
      'inspect the local git working tree',
      'split changes into atomic commits',
      'prepare and apply a commit plan',
      'stage an exact file or hunk set',
      'inspect a local git conflict',
      'resolve a merge conflict',
      'inspect a commit or merge base',
      'read a file or tree at an exact ref',
      'compare two branches or refs',
      ...(repoHostDiscoveryEnabled()
        ? [
            'inspect this repository change on the host',
            'search code commits prs or issues on the host',
            'page through a pull request diff',
            'watch a workflow run until it settles',
          ]
        : []),
    ],
    units: ['git-inspection', 'git-transactions'],
    class: 'mutation',
    operations: [...OPS],
    transaction: { kind: 'git.commit', receipts: true },
    evidence: ['change'],
    resources: ['git'],
    preview: true,
    cancellation: 'cooperative',
    latency: 'fast',
    gate: 'MERCURY_GIT_GRAPH',
    conditions: ['a git repository at, above, or directly below the working directory (or the given cwd)'],
  },
  maxResultSizeChars: 60_000,
  async description() {
    return 'Typed local Git work graph: bounded observation + preview-first atomic commit plans; repository-host PR/checks/issue context and the typed review record. Runs in the session folder or a given cwd: the repository containing that folder, or the one repository directly below it'
  },
  async prompt() {
    return `Inspect local repositories${repoHostDiscoveryEnabled() ? ' and hosted reviews/checks' : ''}; stage exact changes; preview/apply commit groups. Bounded records, stable hunk/plan ids. No fetch, push, history rewrite or worktree-content discard.`
  },
  userFacingName: GIT_TOOL_META.userFacingName,
  shouldDefer: true,
  straightQuoteInputs: ['paths', 'files', 'path', 'file', 'cwd'],
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isEnabled() {
    return gitGraphEnabled()
  },
  isConcurrencySafe(input: Input) {
    return !MUTATING_OPS.has(input?.op)
  },
  isReadOnly: GIT_TOOL_META.isReadOnly,
  getPath(input: Input) {
    return namedFolder(input)
  },
  backfillObservableInput(input: Input): void {
    if (input.op === 'resolve' && input.resolutions && !input.resolutionPlanId) {
      const placed = resolveRepoFolder(folderOf(input))
      if (placed.state !== 'refused') {
        const plan = observableResolution(placed.root, input.resolutions)
        if (!('reason' in plan)) showResolution(input, plan)
      }
    }
    if (input.op !== 'apply' || typeof input.planId !== 'string') return
    const plan = findPlan(input.planId)
    if (!plan) return
    ;(input as Input & { preview?: GitApplyPreview }).preview = {
      groups: plan.groups.map(group => ({ files: [...group.files], message: group.message, ...(group.hunks ? { hunks: group.hunks } : {}) })),
      exclusions: [...plan.exclusions],
    }
  },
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
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
  extractSearchText({ result }) {
    return result
  },
})
