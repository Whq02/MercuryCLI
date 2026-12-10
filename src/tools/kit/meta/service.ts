import { SERVICE_TOOL_NAME } from '../names/service.js'
import type { ToolMeta } from '../toolMeta.js'

const SERVICE_MUTATING_OPS = new Set(['start', 'stop', 'restart', 'input'])

export interface ServiceMetaInput {
  op?: string
  name?: string
}

export const SERVICE_TOOL_META: ToolMeta<ServiceMetaInput> = {
  name: SERVICE_TOOL_NAME,
  userFacingName: () => 'Service',
  getToolUseSummary(input) {
    if (!input?.op) return null
    return `${input.op}${input.name ? ` ${input.name}` : ''}`
  },
  isReadOnly(input) {
    return !(typeof input?.op === 'string' && SERVICE_MUTATING_OPS.has(input.op))
  },
}
