import { z } from 'zod/v4'
import type { ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import {
  mercuryRefsEnabled,
  MERCURY_REF_SCHEME,
} from '../../integrations/resources/contracts.js'
import { resourceAdapterKinds } from '../../integrations/resources/registry.js'
import { getCwd } from '../../platform/files/cwd.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { referenceReadDecision } from '../../integrations/resources/referencePaths.js'
import { INSPECT_TOOL_META } from '../kit/meta/inspect.js'

const INSPECT_TOOL_NAME = 'Inspect' as const

const inputSchema = lazySchema(() =>
  z.strictObject({
    ref: z
      .string()
      .describe(
        'mercury://<kind>[/<id>][?lines=A-B&q=text&cursor=N&limit=N&child=name]. Selectors choose a line range, substring filter, page or named child.',
      ),
  }),
)
type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type Output = {
  ref: string
  state: 'ok' | 'absent' | 'expired' | 'unavailable' | 'busy'
  result: string
  kind?: string
  title?: string
  version?: string
}

async function kindsLine(): Promise<string> {
  return (await resourceAdapterKinds()).map(k => k.kind).join(', ')
}

export const InspectTool = listedTool({
  shouldDefer: true,
  name: INSPECT_TOOL_NAME,
  searchHint: 'read Mercury records by mercury:// reference',
  searchKeywords: ['work-graph', 'objects', 'ref', 'runs', 'receipts', 'tasks', 'crews', 'artifacts', 'agents', 'health', 'seat identity', 'model', 'effort', 'posture', 'engine history'],
  maxResultSizeChars: 100_000,
  strict: true,
  isEnabled() {
    return mercuryRefsEnabled()
  },
  async description() {
    return "Inspect Mercury's durable work graph by mercury:// reference"
  },
  async prompt() {
    return `Read Mercury records by reference. Returns bounded pages and distinct absent, expired or unavailable states. Omitting the id lists objects of that kind.

Kinds: ${await kindsLine()}.
models — mercury://models lists reachable models live; mercury://models/known lists this build's pin tables, not reachability.
seat — mercury://seat gives this turn's model, effort, posture and session engine history with switch times.`
  },
  userFacingName: INSPECT_TOOL_META.userFacingName,
  getToolUseSummary: INSPECT_TOOL_META.getToolUseSummary,
  isReadOnly: INSPECT_TOOL_META.isReadOnly,
  isConcurrencySafe() {
    return true
  },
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
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  extractSearchText({ result }) {
    return result ?? ''
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
})
