import { Text } from '../themedRenderer.js'
import { REWIND_TOOL_META, type RewindMetaInput } from '../../tools/kit/meta/rewind.js'
import type { ToolView } from './contract.js'

const HEADER_CHARS = 80

type Confirmed = { message: string }

const headerOf = (report: string): string =>
  report.length > HEADER_CHARS ? `${report.slice(0, HEADER_CHARS - 3)}…` : report

export const rewindToolView: ToolView<RewindMetaInput, Confirmed> = {
  name: REWIND_TOOL_META.name,
  userFacingName: REWIND_TOOL_META.userFacingName,
  getActivityDescription: REWIND_TOOL_META.getActivityDescription,
  renderToolUseMessage: input => headerOf(input?.report ?? ''),
  renderToolResultMessage: (output: Confirmed) => <Text dimColor>{output.message}</Text>,
}
