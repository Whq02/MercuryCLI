import { Text } from '../themedRenderer.js'
import { STRUCTURED_OUTPUT_TOOL_META } from '../../tools/kit/meta/structuredOutput.js'
import type { ToolView } from './contract.js'

const HEADER_PAIRS = 3

function headerOf(input: Record<string, unknown> | undefined): string {
  const fields = Object.entries(input ?? {})
  if (fields.length === 0) return ''
  if (fields.length > HEADER_PAIRS) {
    return `${fields.length} fields: ${fields.slice(0, HEADER_PAIRS).map(([key]) => key).join(', ')}…`
  }
  return fields.map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(', ')
}

export const structuredOutputToolView: ToolView<Record<string, unknown>, string> = {
  name: STRUCTURED_OUTPUT_TOOL_META.name,
  userFacingName: STRUCTURED_OUTPUT_TOOL_META.userFacingName,
  renderToolUseMessage: input => headerOf(input),
  renderToolUseProgressMessage: () => null,
  renderToolUseRejectedMessage: () => <Text>Structured output rejected</Text>,
  renderToolUseErrorMessage: () => <Text color="error">Structured output failed</Text>,
  renderToolResultMessage: output => <Text>{output}</Text>,
}
