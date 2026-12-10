import {
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
} from '../names/cron.js'
import type { ToolMeta } from '../toolMeta.js'

export const CRON_CREATE_TOOL_META: ToolMeta<{
  cron?: string
  at?: string
  delayMinutes?: number
  prompt?: string
}> = {
  name: CRON_CREATE_TOOL_NAME,
  userFacingName: () => CRON_CREATE_TOOL_NAME,
  isReadOnly: () => false,
}

export const CRON_DELETE_TOOL_META: ToolMeta<{ id?: string }> = {
  name: CRON_DELETE_TOOL_NAME,
  userFacingName: () => CRON_DELETE_TOOL_NAME,
  isReadOnly: () => false,
}

export const CRON_LIST_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: CRON_LIST_TOOL_NAME,
  userFacingName: () => CRON_LIST_TOOL_NAME,
  isReadOnly: () => true,
}
