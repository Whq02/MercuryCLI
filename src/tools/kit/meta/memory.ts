import {
  CORRECT_TOOL_NAME,
  RECALL_TOOL_NAME,
  REFLECT_TOOL_NAME,
  RETAIN_TOOL_NAME,
} from '../names/memory.js'
import type { ToolMeta } from '../toolMeta.js'

export const RETAIN_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: RETAIN_TOOL_NAME,
  userFacingName: () => RETAIN_TOOL_NAME,
  isReadOnly: () => false,
}

export const RECALL_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: RECALL_TOOL_NAME,
  userFacingName: () => RECALL_TOOL_NAME,
  isReadOnly: () => true,
}

export const REFLECT_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: REFLECT_TOOL_NAME,
  userFacingName: () => REFLECT_TOOL_NAME,
  isReadOnly: () => true,
}

export const CORRECT_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: CORRECT_TOOL_NAME,
  userFacingName: () => CORRECT_TOOL_NAME,
  isReadOnly: () => false,
}
