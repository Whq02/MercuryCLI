import { z } from 'zod/v4'
import type { ToolEffectOutcome } from '../kit/tool.js'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { TRANSACTION_TOOL_META } from '../kit/meta/transaction.js'
import { TRANSACTION_TOOL_NAME } from '../kit/names/transaction.js'

const OPS = ['status', 'finish'] as const
const FINISH_VERDICTS = ['completed', 'failed', 'abandoned'] as const
const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.enum(OPS).describe('status: show the record · finish: close and save it'),
    verdict: z.enum(FINISH_VERDICTS).optional().describe('finish, required: "completed", "failed" or "abandoned"'),
    unresolved: z.array(z.string()).optional().describe('finish: real remaining doubt, kept word for word on the record'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type Output = { op: Input['op']; result: string; outcome: ToolEffectOutcome }

export const TransactionTool = listedTool({
  name: TRANSACTION_TOOL_NAME,
  searchHint: 'see what changed and was checked; finish the work only after a passing check',
  maxResultSizeChars: 40_000,
  strict: true,
  shouldDefer: true,
  async description() {
    return 'Show or close the automatic record of the changes and checks in this project'
  },
  async prompt() {
    return `Shows or closes the record Mercury keeps of the work in this project: every change a tool lands and every check that runs — tests, builds, type checks and lints — is recorded as it happens, nothing is written to it by hand, and a record starts with the first change after the last finish; where the project has no test or build setup, reading each changed file back in full counts as the check. status lists outstanding failures first, changes and checks. A failed check needs the same command or a proven superset green; a smaller run cannot clear it. finish checks combined agent work before "completed" and saves the verdict: "completed" lands only when the newest check after the last change passed, has every green run a declared gate asks for and saw the files as they are now, and no later change attempt failed or ended indeterminate, and the record stays open otherwise; "failed" and "abandoned" always land.`
  },
  userFacingName: TRANSACTION_TOOL_META.userFacingName,
  get inputSchema(): SchemaType { return inputSchema() },
  isConcurrencySafe() { return false },
  isReadOnly: TRANSACTION_TOOL_META.isReadOnly,
  validateInput: listedCheck(TRANSACTION_TOOL_NAME, 'validateInput'),
  checkPermissions: listedCheck(TRANSACTION_TOOL_NAME, 'checkPermissions'),
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return { tool_use_id: toolUseId, type: 'tool_result' as const, content: output.result }
  },
  extractSearchText(output: Output) { return output.result ?? '' },
})
