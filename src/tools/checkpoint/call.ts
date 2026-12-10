import { findActiveCheckpoint } from '../../engine/compaction/checkpointRewind.js'
import type { ToolCall } from '../kit/tool.js'
import { refusal } from './contextOnlyTool.js'
import type { Input, Output } from './CheckpointTool.js'

const nestedCheckpoint = (goal: string | undefined): Error =>
  refusal(`a checkpoint is already active${goal ? ` (goal: ${goal})` : ''} — Rewind { report } first; nested checkpoints are not supported.`)

const taken = (count: number): string =>
  `Checkpoint taken (${count} messages). Rewind { report } restores this context state; files and git are never touched.`

export const checkpointCall: ToolCall<Input, Output> = async ({ goal }, context) => {
  const messages = context.messages ?? []
  const active = findActiveCheckpoint(messages)
  if (active !== null) throw nestedCheckpoint(active.goal)
  const data: Output = { message: taken(messages.length), goal, messageCount: messages.length, takenAt: new Date().toISOString() }
  return { data }
}
