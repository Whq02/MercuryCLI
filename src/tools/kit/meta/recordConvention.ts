import { RECORD_CONVENTION_TOOL_NAME } from '../names/recordConvention.js'
import type { ToolMeta } from '../toolMeta.js'

export interface RecordConventionMetaInput {
  rule?: string
  replaces?: string
}

export const RECORD_CONVENTION_TOOL_META: ToolMeta<RecordConventionMetaInput> = {
  name: RECORD_CONVENTION_TOOL_NAME,
  userFacingName: () => RECORD_CONVENTION_TOOL_NAME,
  getActivityDescription(input) {
    return input?.rule ? 'Recording a project convention' : 'Recording'
  },
  isReadOnly: () => false,
}
