import { submitSessionScheduleEdit } from '../../daemon/saturn/sessionScheduleBridge.js'
import type { ToolCall } from '../kit/tool.js'
import { CRON_DELETE_TOOL_NAME } from './prompt.js'
import type { DeleteInput, DeleteOutput } from './CronDeleteTool.js'

const REMOVAL_NOTE = 'Removal submitted — the daemon applies it at the facts beat; the session receipt confirms.'

function submitRemoval(id: string): DeleteOutput {
  const submitted = submitSessionScheduleEdit({ op: 'remove', scheduleId: id })
  if (submitted.road === 'refused') throw new Error(`${CRON_DELETE_TOOL_NAME}: ${submitted.reason}`)
  return { id, note: REMOVAL_NOTE }
}

export const cronDeleteCall: ToolCall<DeleteInput, DeleteOutput> = async ({ id }) => {
  return { data: submitRemoval(id) }
}
