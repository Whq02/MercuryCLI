import { findActiveCheckpoint } from '../../engine/compaction/checkpointRewind.js'
import type { ToolCall } from '../kit/tool.js'
import { refusal } from '../checkpoint/contextOnlyTool.js'
import type { Input, Output } from './RewindTool.js'

const emptyReport = (): Error => refusal('the report is empty — the report is the one artifact that survives the rewind; write the findings before rewinding.')

const noCheckpoint = (): Error => refusal('no active checkpoint — Checkpoint { goal } takes one before an exploration; a checkpoint already rewound cannot be rewound again.')

const accepted = (abandoned: number): string =>
  `Rewind accepted — applies at the end of this turn. The next model call sees the pre-exploration context ` +
  `(${abandoned} message(s) leave the model context; the operator's transcript keeps them; files/git untouched).`

export const rewindCall: ToolCall<Input, Output> = async ({ report }, context) => {
  if (report.trim() === '') throw emptyReport()
  const messages = context.messages ?? []
  const active = findActiveCheckpoint(messages)
  if (active === null) throw noCheckpoint()
  const abandoned = Math.max(0, messages.length - (active.boundaryIndex + 1))
  const data: Output = { message: accepted(abandoned), goal: active.goal, abandonedMessages: abandoned }
  return { data }
}
