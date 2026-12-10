import { TRANSACTION_TOOL_NAME } from '../names/transaction.js'
import type { ToolMeta } from '../toolMeta.js'

export const TRANSACTION_TOOL_META: ToolMeta<{ op?: string }> = {
  name: TRANSACTION_TOOL_NAME,
  userFacingName: () => 'Transaction',
  isReadOnly(input) {
    return input?.op === 'status'
  },
}
