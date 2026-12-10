import type { ToolCall } from '../kit/tool.js'
import type { Input, Output } from './StructuredOutputTool.js'

const SUCCESS_MESSAGE: Output = 'Structured output provided successfully'
type Delivered = { data: Output; structured_output: unknown }

export const delivered = (input: unknown): Delivered => ({ data: SUCCESS_MESSAGE, structured_output: input })

export const structuredOutputCall: ToolCall<Input, Output> = async input => delivered(input)
