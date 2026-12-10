import { listedCheck, listedTool } from '../kit/listedTool.js'
import { isRemotePath, remoteIdentity } from '../../platform/remote-file-target/target.js'
import { displayAddressedTarget } from '../../platform/files/file.js'
import { getCwd } from '../../platform/files/cwd.js'
import { getEngineModel } from '../../models/catalogue/engineModel.js'
import { expandPath, hasControlCharacter } from '../../platform/files/path.js'
import { windowsPathNeedsPermission } from '../../permissions/rules/windowsPath.js'
import { matchWildcardPattern } from '../../permissions/rules/shellRuleMatching.js'
import { resolveModelCapabilities } from '../../models/facts/capabilities.js'
import { DESCRIPTION, READ_TOOL_NAME, LINE_FORMAT_INSTRUCTION, renderPromptTemplate } from '../kit/names/read.js'
import { READ_TOOL_META } from '../kit/meta/read.js'
import { parseRichFormatTarget } from './readRichFormats.js'
import { parseReadQueryTarget } from './readQueryTarget.js'
import { classifyReadTarget, readTargetPromptLines, readTargetsEnabled } from './readTarget.js'
import { inputSchema, type Input, outputSchema } from './call/schema.js'
import { splitPathRangeSelector } from './call/target.js'
import { mapToolResultToToolResultBlockParam } from './call/resultBlock.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export type { Input, Output } from './call/schema.js'

export const ReadTool = listedTool({
  name: READ_TOOL_NAME,
  strict: true,
  isReadOnly: READ_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  maxResultSizeChars: Infinity,
  straightQuoteInputs: ['file_path'],
  get inputSchema() {
    return inputSchema()
  },
  outputSchema,
  userFacingName: READ_TOOL_META.userFacingName,
  getToolUseSummary: READ_TOOL_META.getToolUseSummary,
  getActivityDescription: READ_TOOL_META.getActivityDescription,
  isSearchOrReadCommand: READ_TOOL_META.isSearchOrReadCommand,
  extractSearchText: () => '',
  mapToolResultToToolResultBlockParam,
  getPath(input?: { file_path?: string }): string {
    const raw = input?.file_path
    if (!raw) return getCwd()
    const query = parseReadQueryTarget(raw)
    const source = query !== null ? query.source : raw
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(source)) return source
    const { rawPath: withoutRange } = splitPathRangeSelector(source, expandPath(source))
    const rich = parseRichFormatTarget(withoutRange)
    if (rich?.subtarget !== undefined) return rich.containerPath
    return withoutRange
  },
  checkPermissions: listedCheck(READ_TOOL_NAME, 'checkPermissions'),
  preparePermissionMatcher(input: Input) {
    const query = parseReadQueryTarget(input.file_path)
    const source = query !== null ? query.source : input.file_path
    return (rulePattern: string) => matchWildcardPattern(rulePattern, source)
  },
  backfillObservableInput(input: Input) {
    const query = parseReadQueryTarget(input.file_path)
    const source = query !== null ? query.source : input.file_path
    if (hasControlCharacter(source) || windowsPathNeedsPermission(source)) return
    let resolved: string
    if (isRemotePath(source)) {
      resolved = remoteIdentity(source)
    } else if (classifyReadTarget(source).kind !== 'file') {
      resolved = source
    } else {
      resolved = displayAddressedTarget(source, expandPath)
    }
    input.file_path = query !== null ? `${resolved}${query.suffix}` : resolved
  },
  async description() {
    let text = DESCRIPTION
    if (readTargetsEnabled()) {
      text +=
        ' Also reads directories (bounded listings), mercury:// resources, and routes http(s) URL targets to the WebFetch tool by name.'
    }
    try {
      const { readSteeringLine } = await import('../../sessions/project-intel/steering.js')
      const steering = readSteeringLine()
      if (steering) text += steering
    } catch (error) {
      passedOver(error)
    }
    return text
  },
  async prompt(options) {
    const media = resolveModelCapabilities(options?.model ?? getEngineModel()).media
    return renderPromptTemplate(
      LINE_FORMAT_INSTRUCTION,
      media,
      readTargetsEnabled() ? readTargetPromptLines() : undefined,
    )
  },
  validateInput: listedCheck(READ_TOOL_NAME, 'validateInput'),
})

