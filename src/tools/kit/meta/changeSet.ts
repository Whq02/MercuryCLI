import { CHANGESET_TOOL_NAME } from '../names/changeSet.js'
import type { ToolMeta } from '../toolMeta.js'

export interface ChangeSetMetaInput {
  op?: 'preview' | 'apply' | 'status' | 'discard'
  changes?: Array<{ file_path?: string; hunks?: unknown[] }>
  patch?: string
  plan_id?: string
}

export const CHANGESET_TOOL_META: ToolMeta<ChangeSetMetaInput> = {
  name: CHANGESET_TOOL_NAME,
  userFacingName: () => 'ChangeSet',
  getToolUseSummary(input) {
    if (!input?.op) return null
    if (Array.isArray(input.changes) && input.changes.length > 0) {
      return `${input.op} · ${input.changes.length} file${input.changes.length === 1 ? '' : 's'}`
    }
    if (typeof input.patch === 'string' && input.patch.length > 0) {
      const files = new Set(
        [...input.patch.matchAll(/^(?:file|create)\s+(\S+)(?=\s|$)/gm)].map(m => m[1]),
      ).size
      return files > 0 ? `${input.op} · patch (${files} file${files === 1 ? '' : 's'})` : `${input.op} · patch`
    }
    return input.plan_id ? `${input.op} · ${input.plan_id}` : input.op
  },
  getActivityDescription(input) {
    if (!input?.op) return 'Change set'
    return input.op === 'apply' ? 'Applying change set' : `Change set ${input.op}`
  },
  isReadOnly(input) {
    return input?.op !== 'apply'
  },
}
