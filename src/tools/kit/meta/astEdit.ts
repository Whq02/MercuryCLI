import { truncate } from '../../../platform/text/format.js'
import { plural } from '../../../platform/text/strings.js'
import { AST_EDIT_TOOL_NAME } from '../names/astEdit.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../toolLimits.js'
import type { ToolMeta } from '../toolMeta.js'

export interface AstEditMetaInput {
  pattern?: string
  rewrite?: string
  rules?: Array<{ pattern?: string; rewrite?: string }>
  path?: string
  glob?: string
  apply?: boolean
}

export const AST_EDIT_TOOL_META: ToolMeta<AstEditMetaInput> = {
  name: AST_EDIT_TOOL_NAME,
  userFacingName: () => 'Structural edit',
  getToolUseSummary(input) {
    if (input?.rules?.length) {
      const first = input.rules[0]
      const head =
        input.rules.length === 1 && first?.pattern
          ? `${first.pattern} → ${first.rewrite ?? ''}`
          : `${input.rules.length} rules (${first?.pattern ?? ''}…)`
      return truncate(`${input.apply ? 'apply ' : 'dry run '}${head}`, TOOL_SUMMARY_MAX_LENGTH)
    }
    if (!input?.pattern) return null
    const head = `${input.pattern} → ${input.rewrite ?? ''}`
    return truncate(`${input.apply ? 'apply ' : 'dry run '}${head}`, TOOL_SUMMARY_MAX_LENGTH)
  },
  getActivityDescription(input) {
    if (input?.rules?.length) {
      const count = `${input.rules.length} ${plural(input.rules.length, 'rule')}`
      return input.apply ? `Rewriting ${count}` : `Planning ${count}`
    }
    if (!input?.pattern) return 'Structural edit'
    return input.apply ? `Rewriting ${input.pattern}` : `Planning a rewrite of ${input.pattern}`
  },
  isReadOnly(input) {
    return input?.apply !== true
  },
}
