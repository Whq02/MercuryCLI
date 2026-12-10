import { z } from 'zod/v4'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { mercuryRefsEnabled } from '../../integrations/resources/contracts.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { INSPECT_TOOL_META } from '../kit/meta/inspect.js'

export const INSPECT_TOOL_NAME = 'Inspect' as const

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
  const { resourceAdapterKinds } = await import('../../integrations/resources/registry.js')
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
  checkPermissions: listedCheck(INSPECT_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(INSPECT_TOOL_NAME, 'validateInput'),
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
