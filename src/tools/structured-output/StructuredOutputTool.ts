import { z } from 'zod/v4'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../kit/names/structuredOutput.js'
import { STRUCTURED_OUTPUT_TOOL_META } from '../kit/meta/structuredOutput.js'

const inputSchema = lazySchema(() => z.looseObject({}))
const outputSchema = lazySchema(() => z.string().describe("The synthetic tool's echoed output text"))
type InputSchema = ReturnType<typeof inputSchema>
type OutputSchema = ReturnType<typeof outputSchema>
export type Input = z.infer<InputSchema>
export type Output = z.infer<OutputSchema>

const PROMPT = `Use this tool to provide your final structured output. Call it exactly once, at the end of your response, with the output in the requested format.`

export const StructuredOutputTool = listedTool({
  name: STRUCTURED_OUTPUT_TOOL_NAME,
  userFacingName: STRUCTURED_OUTPUT_TOOL_META.userFacingName,
  searchHint: 'return the final response as structured JSON output',
  maxResultSizeChars: 100_000,
  isMcp: false,
  isEnabled: () => true,
  isReadOnly: STRUCTURED_OUTPUT_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  isOpenWorld: () => false,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async description() {
    return 'Returns structured output in the requested format.'
  },
  async prompt() {
    return PROMPT
  },
  async checkPermissions(input) {
    return { behavior: 'allow', updatedInput: input }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: output,
    }
  },
} satisfies ListedToolDef<InputSchema, Output>)
