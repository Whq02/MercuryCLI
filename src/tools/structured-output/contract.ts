import type { SchemaMode } from '../../crew/agents/agentDefinition.js'
import { CREWMATE_OUTCOME_SCHEMA } from './crewmateOutcome.js'

export type OutcomeDrawing = 'note' | 'nothing'
export type ContractSource = 'dispatch' | 'agent-definition' | 'built-in'

export type StructuredContract = {
  schema: Record<string, unknown>
  mode: SchemaMode
  source: ContractSource
  draws?: OutcomeDrawing
}

export type ResultStatus = 'valid' | 'repaired' | 'missing' | 'invalid'

type CallContract = { output_schema?: Record<string, unknown>; schema_mode?: SchemaMode }
type DefinitionContract = { outputSchema?: Record<string, unknown>; schemaMode?: SchemaMode }

export function resolveStructuredContract(call: CallContract, definition: DefinitionContract): StructuredContract {
  if (call.output_schema !== undefined) {
    return { schema: call.output_schema, mode: call.schema_mode ?? 'strict', source: 'dispatch' }
  }
  const asked = call.schema_mode ?? definition.schemaMode
  if (definition.outputSchema !== undefined) {
    return { schema: definition.outputSchema, mode: asked ?? 'strict', source: 'agent-definition' }
  }
  return { schema: CREWMATE_OUTCOME_SCHEMA, mode: asked ?? 'permissive', source: 'built-in' }
}
