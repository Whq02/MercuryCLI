import type { SchemaMode } from '../../crew/agents/agentDefinition.js'

export type ContractSource = 'dispatch' | 'agent-definition' | 'built-in'

export type StructuredContract = {
  schema: Record<string, unknown>
  mode: SchemaMode
  source: ContractSource
}

export type ResultStatus = 'valid' | 'repaired' | 'missing' | 'invalid'
