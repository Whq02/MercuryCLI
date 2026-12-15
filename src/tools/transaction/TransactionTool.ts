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
  searchHint: 'show recorded changes and checks or finish the work',
  maxResultSizeChars: 40_000,
  strict: true,
  shouldDefer: true,
  async description() {
    return 'Show or close the automatic record of the changes and checks in this project'
  },
  async prompt() {
    return `Shows or closes the project record. Mercury records changes and checks as they happen. Use status to see the record, or finish to save it with your verdict and any unresolved work.`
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
