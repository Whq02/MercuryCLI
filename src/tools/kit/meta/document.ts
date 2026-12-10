import { DOCUMENT_TOOL_NAME } from '../names/document.js'
import type { ToolMeta } from '../toolMeta.js'

export const DOCUMENT_TOOL_META: ToolMeta<{ op?: string; output?: string }> = {
  name: DOCUMENT_TOOL_NAME,
  userFacingName: () => DOCUMENT_TOOL_NAME,
  isReadOnly: input => input?.op === 'inspect' || (input?.op === 'cite' && !input.output),
}
