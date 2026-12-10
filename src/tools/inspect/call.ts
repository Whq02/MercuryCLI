import type { ToolCall, ToolChecks, ToolUseContext } from '../kit/tool.js'
import { resolveResource } from '../../integrations/resources/registry.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { getCwd } from '../../platform/files/cwd.js'
import { type Input, type Output, INSPECT_TOOL_NAME } from './InspectTool.js'
import { MERCURY_REF_SCHEME } from '../../integrations/resources/contracts.js'
import { referenceReadDecision } from '../../integrations/resources/referencePaths.js'

export const inspectCall: ToolCall<Input, Output> = async (input, context) => {
  const startedAt = Date.now()
  const result = await resolveResource(input.ref, {
    owner: ownerFromToolUseContext(context),
    cwd: getCwd(),
    getAppState: context.getAppState as (() => unknown) | undefined,
    engineModel: context.options?.engineModel,
  })
  let output: Output
  if (result.state === 'ok') {
    const r = result.resource
    const lines: string[] = [
      `${r.title} [${r.kind}${r.version ? ` · v ${r.version}` : ''}]`,
      r.summary,
    ]
    if (r.children?.length) {
      lines.push('', `children (${r.children.length}):`)
      for (const c of r.children) {
        lines.push(`  ${c.ref} — ${c.title} (${c.summary})`)
      }
    }
    if (r.text) {
      lines.push('', r.text)
    }
    if (r.page) {
      lines.push(
        '',
        `[page: cursor ${r.page.cursor}${r.page.total !== undefined ? ` of ${r.page.total} lines` : ''}${r.page.hasMore ? ` — more available: ?cursor=${r.page.cursor + (r.text?.split('\n').length ?? 0)}` : ' — end'}]`,
      )
    }
    output = {
      ref: r.ref,
      state: 'ok',
      result: lines.join('\n'),
      kind: r.kind,
      title: r.title,
      ...(r.version ? { version: r.version } : {}),
    }
  } else {
    output = {
      ref: input.ref,
      state: result.state,
      result: `${result.state.toUpperCase()}: ${result.note}`,
    }
  }
  return {
    data: output,
    effect: {
      outcome: result.state === 'ok' ? ('succeeded' as const) : ('no-change' as const),
      operation: 'inspect.read',
      changedPaths: [],
      evidence:
        result.state === 'ok'
          ? `resolved ${input.ref}`
          : `${result.state}: ${input.ref}`,
      startedAt,
      completedAt: Date.now(),
    },
  }
}

export const inspectChecks = {
  async checkPermissions(input: Input, context: ToolUseContext) {
    const judged = await referenceReadDecision(INSPECT_TOOL_NAME, input.ref, input, context.getAppState().toolPermissionContext, getCwd())
    return judged ?? { behavior: 'allow' as const, updatedInput: input }
  },
  async validateInput(input: Input) {
    if (!input.ref.startsWith(MERCURY_REF_SCHEME)) {
      return {
        result: false as const,
        message: `ref must start with ${MERCURY_REF_SCHEME} (got '${input.ref.slice(0, 40)}')`,
        errorCode: 1,
      }
    }
    return { result: true as const }
  },
} satisfies ToolChecks<Input>
