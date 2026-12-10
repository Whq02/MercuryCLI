import type { Tool } from '../../tools/kit/tool.js'
import type { Message } from '../message-shapes/message.js'
import {
  extractDiscoveredToolNames,
  isToolSearchEnabledOptimistic,
  isToolSearchToolAvailable,
} from '../messages/toolSearch.js'
import { isDeferredToolFor } from '../../tools/tool-search/prompt.js'
import { TOOL_SEARCH_TOOL_NAME } from '../../tools/kit/names/toolSearch.js'
import { deferralSearchIsServerSide, deferralWireFormFor } from '../../models/roads/deferralWire.js'
import { getEngineModel } from '../../models/catalogue/engineModel.js'

type SchemaHintAsk = {
  tool: Tool
  messages: Message[]
  tools: readonly { name: string }[]
  model: string
}

type SchemaHintSilence =
  | 'tool-search-off'
  | 'tool-search-not-callable'
  | 'schema-sent'
  | 'server-side-search'
  | 'already-loaded'

const SCHEMA_HINT_SILENCES: ReadonlyArray<readonly [SchemaHintSilence, (ask: SchemaHintAsk) => boolean]> = [
  ['tool-search-off', () => !isToolSearchEnabledOptimistic()],
  ['tool-search-not-callable', ({ tools }) => !isToolSearchToolAvailable(tools)],
  ['schema-sent', ({ tool, model, messages }) => !isDeferredToolFor(tool, model, undefined, messages)],
  ['server-side-search', ({ model }) => deferralSearchIsServerSide(deferralWireFormFor(model).form)],
  ['already-loaded', ({ tool, messages }) => extractDiscoveredToolNames(messages).has(tool.name)],
]

export function schemaHintSilence(ask: SchemaHintAsk): SchemaHintSilence | null {
  return SCHEMA_HINT_SILENCES.find(([, holds]) => holds(ask))?.[0] ?? null
}

export function loadRoadSentence(toolName: string): string {
  return `Load it with one call — ${TOOL_SEARCH_TOOL_NAME} with query "select:${toolName}" — then make this call again.`
}

export function schemaNotSentWords(toolName: string): string {
  return (
    `\n\nThe ${toolName} schema was not in this turn's request: the tool sits in the deferred set and nothing in this conversation has loaded it yet. ` +
    `Without the schema in front of you, every typed parameter (an array, a number, a boolean) went out as a string, and the parser refused the call for that. ` +
    loadRoadSentence(toolName)
  )
}

export function buildSchemaNotSentHint(
  tool: Tool,
  messages: Message[],
  tools: readonly { name: string }[],
  model: string = getEngineModel(),
): string | null {
  return schemaHintSilence({ tool, messages, tools, model }) === null ? schemaNotSentWords(tool.name) : null
}
