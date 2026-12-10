import { z } from 'zod/v4'
import { compileJsonSchema, formatSchemaIssues } from '../../platform/json-schema/jsonSchemaEngine.js'
import { buildTool, type Tool, type ToolDef, type ToolInputJSONSchema } from '../kit/tool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../kit/names/structuredOutput.js'
import { STRUCTURED_OUTPUT_TOOL_META } from '../kit/meta/structuredOutput.js'
import { conformEnumCase } from './enumCase.js'
export { STRUCTURED_OUTPUT_TOOL_NAME }

export function isStructuredOutputToolEnabled({ isNonInteractiveSession }: { isNonInteractiveSession: boolean }): boolean {
  return isNonInteractiveSession
}

const inputSchema = lazySchema(() => z.looseObject({}))
const outputSchema = lazySchema(() => z.string().describe("The synthetic tool's echoed output text"))
type InputSchema = ReturnType<typeof inputSchema>
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

const SUCCESS_MESSAGE: Output = 'Structured output provided successfully'
const PROMPT = `Use this tool to provide your final structured output. Call it exactly once, at the end of your response, with the output in the requested format.`
type Delivered = { data: Output; structured_output: unknown }

const delivered = (input: unknown): Delivered => ({ data: SUCCESS_MESSAGE, structured_output: input })
export const StructuredOutputTool = buildTool({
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
  async call(input) {
    return delivered(input)
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: output,
    }
  },
} satisfies ToolDef<InputSchema, Output>)

class SchemaMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SchemaMismatchError'
  }
}

type SchemaBoundResult = { ok: true; tool: Tool } | { ok: false; error: string }

const schemaBoundCache = new WeakMap<object, SchemaBoundResult>()

export function getSchemaBoundStructuredOutputTool(jsonSchema: object): SchemaBoundResult {
  const cached = schemaBoundCache.get(jsonSchema)
  if (cached !== undefined) return cached
  const compiled = compileJsonSchema(jsonSchema)
  if (!compiled.ok) {
    const failed: SchemaBoundResult = { ok: false, error: compiled.error }
    schemaBoundCache.set(jsonSchema, failed)
    return failed
  }
  const tool: Tool = {
    ...StructuredOutputTool,
    inputJSONSchema: jsonSchema as ToolInputJSONSchema,
    async call(input) {
      const conformed = conformEnumCase(jsonSchema, input)
      const issues = compiled.check(conformed)
      if (issues.length > 0) {
        throw new SchemaMismatchError(
          `Output does not match the required schema: ${formatSchemaIssues(issues)}`,
        )
      }
      return delivered(conformed)
    },
  }
  const result: SchemaBoundResult = { ok: true, tool }
  schemaBoundCache.set(jsonSchema, result)
  return result
}
