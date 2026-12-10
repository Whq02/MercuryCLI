import { Text } from '../themedRenderer.js'
import {
  CHECKPOINT_TOOL_META,
  type CheckpointMetaInput,
} from '../../tools/kit/meta/checkpoint.js'
import type { ToolView } from './contract.js'

type Confirmed = { message: string }

export const checkpointToolView: ToolView<CheckpointMetaInput, Confirmed> = {
  name: CHECKPOINT_TOOL_META.name,
  userFacingName: CHECKPOINT_TOOL_META.userFacingName,
  getActivityDescription: CHECKPOINT_TOOL_META.getActivityDescription,
  renderToolUseMessage: input => input?.goal ?? '',
  renderToolResultMessage: (output: Confirmed) => <Text dimColor>{output.message}</Text>,
}
