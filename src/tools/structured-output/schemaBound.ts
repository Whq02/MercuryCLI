import { compileJsonSchema, formatSchemaIssues } from '../../platform/json-schema/jsonSchemaEngine.js'
import type { Tool, ToolInputJSONSchema } from '../kit/tool.js'
import { delivered } from './call.js'
import { conformEnumCase } from './enumCase.js'
import { StructuredOutputTool } from './StructuredOutputTool.js'

export function isStructuredOutputToolEnabled({ isNonInteractiveSession }: { isNonInteractiveSession: boolean }): boolean {
  return isNonInteractiveSession
}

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
