import { CREWMATE_TOOL_NAME } from '../names/crewmate.js'
import type { ToolMeta } from '../toolMeta.js'

export interface CrewmateMetaInput {
  description?: string
  prompt?: string
  crewmate_type?: string
  model?: string
  run_in_background?: boolean
  name?: string
}

export const GENERIC_CREWMATE_LABEL = 'crewmate'

export const CREWMATE_TOOL_META: ToolMeta<CrewmateMetaInput> = {
  name: CREWMATE_TOOL_NAME,
  userFacingName(input) {
    const type = input?.crewmate_type
    if (!type || type === 'mercury-crew' || type === 'worker') {
      return GENERIC_CREWMATE_LABEL
    }
    return type
  },
  getActivityDescription(input) {
    return input?.description ?? 'Running task'
  },
  isReadOnly: () => true,
}
