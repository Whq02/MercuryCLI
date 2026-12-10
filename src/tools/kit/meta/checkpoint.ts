import { CHECKPOINT_TOOL_NAME } from '../names/checkpoint.js'
import type { ToolMeta } from '../toolMeta.js'

export interface CheckpointMetaInput {
  goal?: string
}

export const CHECKPOINT_TOOL_META: ToolMeta<CheckpointMetaInput> = {
  name: CHECKPOINT_TOOL_NAME,
  userFacingName: () => 'Checkpoint',
  getActivityDescription: input => (input?.goal ? `Checkpointing: ${input.goal}` : 'Checkpointing'),
  isReadOnly: () => true,
}
