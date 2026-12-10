import { getTaskOutputDir } from '../../../engine/task-framework/diskOutput.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { getDisplayPath } from '../../../platform/files/file.js'
import { truncatePathMiddle } from '../../../platform/text/truncate.js'
import { READ_TOOL_NAME } from '../names/read.js'
import { isPathInside } from '../pathPrefix.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../toolLimits.js'
import type { ToolMeta } from '../toolMeta.js'

export interface ReadMetaInput {
  file_path?: string
}

const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,20}$/

export function crewmateOutputTaskId(filePath: string | undefined): string | null {
  if (!filePath) return null
  try {
    const outputDir = getTaskOutputDir()
    if (!isPathInside(filePath, outputDir)) return null
    const base = filePath.split(/[\\/]/).pop() ?? ''
    const withoutSuffix = base.endsWith('.output') ? base.slice(0, -'.output'.length) : base
    return TASK_ID_PATTERN.test(withoutSuffix) ? withoutSuffix : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

function getReadToolUseSummary(input?: Partial<ReadMetaInput>): string | null {
  if (!input?.file_path) return null
  const taskId = crewmateOutputTaskId(input.file_path)
  if (taskId !== null) return taskId
  return truncatePathMiddle(getDisplayPath(input.file_path), TOOL_SUMMARY_MAX_LENGTH)
}

export const READ_TOOL_META: ToolMeta<ReadMetaInput> = {
  name: READ_TOOL_NAME,
  userFacingName(input) {
    return crewmateOutputTaskId(input?.file_path) !== null ? 'Read crewmate output' : READ_TOOL_NAME
  },
  getToolUseSummary: getReadToolUseSummary,
  getActivityDescription(input) {
    const summary = getReadToolUseSummary(input)
    return summary ? `Reading ${summary}` : 'Reading a file'
  },
  isReadOnly: () => true,
  isSearchOrReadCommand: () => ({ isSearch: false, isRead: true }),
}
