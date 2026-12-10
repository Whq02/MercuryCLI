import { RESUME_CREWMATE_TOOL_NAME } from '../names/resumeCrewmate.js'
import type { ToolMeta } from '../toolMeta.js'

export const RESUME_CREWMATE_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: RESUME_CREWMATE_TOOL_NAME,
  userFacingName: () => RESUME_CREWMATE_TOOL_NAME,
  isReadOnly: () => true,
}
